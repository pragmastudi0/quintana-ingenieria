from __future__ import annotations

import shutil
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from vial_worker.config import WorkerSettings
from vial_worker.gps import (
    GpsPoint,
    InterpolatedPosition,
    assess_gps_sync,
    build_linestring_wkt,
    compute_position_confidence,
    distance_along_track_meters,
    estimate_chainage_km,
    extract_gpmf_gps,
    filter_points_for_window,
    haversine_meters,
    interpolate_position,
    parse_gpx,
)
from vial_worker.media import (
    extract_frames_at_timestamps,
    probe_video,
    probe_video_frame_timestamps,
)
from vial_worker.quality import (
    downsample_gray_for_motion,
    evaluate_frame_quality,
    is_visually_stopped,
)
from vial_worker.queue import QueueClient, SurveyRecord, VideoRecord
from vial_worker.segments import build_time_segments
from vial_worker.storage import (
    JobCancelledError,
    cleanup_video_cache,
    download_and_cache_gps,
    download_and_hash_video,
    save_local_frame,
    sha256_bytes,
    wait_with_abort,
)


def _check_aborted(is_aborted: Callable[[], bool]) -> None:
    if is_aborted():
        raise JobCancelledError("Trabajo cancelado o arrendamiento vencido")


@dataclass(frozen=True)
class _CandidateFrame:
    pts_seconds: float
    pos: InterpolatedPosition | None
    captured_at: datetime | None
    cumulative_m: float


def _resolve_video_start_utc(
    video: VideoRecord,
    chapters: list[VideoRecord],
) -> datetime | None:
    if video.recorded_at is not None:
        return (
            video.recorded_at.astimezone(UTC)
            if video.recorded_at.tzinfo
            else video.recorded_at.replace(tzinfo=UTC)
        )
    for ch in chapters:
        if ch.recorded_at is not None and ch.chapter_index < video.chapter_index:
            base = (
                ch.recorded_at.astimezone(UTC)
                if ch.recorded_at.tzinfo
                else ch.recorded_at.replace(tzinfo=UTC)
            )
            delta = max(0.0, video.time_offset_seconds - ch.time_offset_seconds)
            return base + timedelta(seconds=delta)
    return None


def _resolve_quality_thresholds(
    settings: WorkerSettings,
    quality_config: dict[str, Any] | None,
) -> dict[str, float]:
    cfg = quality_config or {}

    def _num(key: str, default: float) -> float:
        raw = cfg.get(key)
        if raw is None or raw == "":
            return default
        try:
            return float(raw)
        except (TypeError, ValueError):
            return default

    return {
        "min_blur_variance": max(0.0, _num("min_blur_variance", settings.min_blur_variance)),
        "min_brightness_mean": max(0.0, _num("min_brightness_mean", settings.min_brightness_mean)),
        "max_brightness_mean": min(
            255.0, _num("max_brightness_mean", settings.max_brightness_mean)
        ),
        "max_overexposed_ratio": min(
            1.0, max(0.0, _num("max_overexposed_ratio", settings.max_overexposed_ratio))
        ),
    }


def _load_gps_points(
    *,
    survey: SurveyRecord,
    video: VideoRecord,
    video_path: Path,
    run_id: str,
    settings: WorkerSettings,
) -> tuple[list[GpsPoint], str, bool]:
    service_key = settings.supabase_service_role_key.get_secret_value()

    if survey.external_gps_path:
        raw_bytes, cache_hit = download_and_cache_gps(
            supabase_url=settings.supabase_url,
            service_role_key=service_key,
            storage_path=survey.external_gps_path,
            run_id=run_id,
            cache_dir=settings.worker_cache_dir,
            bucket="survey-gps",
        )
        return parse_gpx(raw_bytes), "gpx", cache_hit

    if video.has_embedded_gps:
        gpmf_points = extract_gpmf_gps(video_path)
        if gpmf_points:
            return gpmf_points, "gpmf", False

    return [], "none", False


def handle_validate_video(
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    is_aborted: Callable[[], bool],
) -> None:
    """Descarga/cachea el original, calcula SHA-256, valida con ffprobe y divide en tramos."""
    video = queue.get_video_record(job["video_id"])
    _check_aborted(is_aborted)

    cached = download_and_hash_video(
        supabase_url=settings.supabase_url,
        service_role_key=settings.supabase_service_role_key.get_secret_value(),
        bucket=video.storage_bucket,
        storage_path=video.storage_path,
        video_id=str(video.id),
        worker_id=settings.worker_id,
        cache_dir=settings.worker_cache_dir,
        expected_sha256=video.sha256,
        cancel_check=is_aborted,
    )
    _check_aborted(is_aborted)

    if not wait_with_abort(settings.simulate_step_delay_seconds, is_aborted):
        raise JobCancelledError("Trabajo interrumpido durante validación")

    sha256 = queue.record_video_sha256(video.id, cached.sha256)
    probe = probe_video(cached.path)
    _check_aborted(is_aborted)

    chapters = queue.list_survey_videos(video.survey_id)
    accumulated_offset = round(
        sum(
            float(c.duration_seconds or 0.0)
            for c in chapters
            if c.chapter_index < video.chapter_index
        ),
        3,
    )

    queue.update_video_probe_metadata(
        video.id,
        duration_seconds=probe.duration_seconds,
        width=probe.width,
        height=probe.height,
        fps=probe.fps,
        codec=probe.codec,
        has_embedded_gps=probe.has_gpmf_stream,
        recorded_at=probe.recorded_at,
        rotation_degrees=probe.rotation_degrees,
        is_vfr=probe.is_vfr,
        time_offset_seconds=accumulated_offset,
    )

    effective_duration = probe.duration_seconds or video.duration_seconds
    segments = build_time_segments(
        effective_duration,
        segment_duration_seconds=settings.segment_duration_seconds,
    )

    run_id = str(job["run_id"])
    next_jobs = [
        {
            "job_type": "extract_frames",
            "segment_index": seg.index,
            "segment_start_seconds": seg.start_seconds,
            "segment_end_seconds": seg.end_seconds,
            "idempotency_key": f"{run_id}:extract_frames:{seg.index}",
            "payload": {
                "sha256": sha256,
                "segment_start_seconds": seg.start_seconds,
                "segment_end_seconds": seg.end_seconds,
            },
        }
        for seg in segments
    ]

    cache_label = "caché local" if cached.cache_hit else "descarga por streaming"
    rot_note = f", rot {probe.rotation_degrees}°" if probe.rotation_degrees else ""
    vfr_note = ", VFR" if probe.is_vfr else ""
    clock_note = "" if probe.recorded_at else ", sin creation_time"
    queue.complete_job(
        job["id"],
        settings.worker_id,
        next_jobs=next_jobs,
        run_status="archivo_validado",
        event_message=(
            f"Archivo validado ({cache_label}, SHA-256 {sha256[:12]}…, "
            f"{probe.codec} {probe.width}×{probe.height}{rot_note}{vfr_note}{clock_note}). "
            f"Dividido en {len(segments)} tramo(s)."
        ),
    )


def handle_extract_frames(
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    is_aborted: Callable[[], bool],
) -> None:
    """Extrae fotogramas por PTS real en caché local con validación horaria de GPX."""
    video = queue.get_video_record(job["video_id"])
    survey = queue.get_survey_record(video.survey_id)
    chapters = queue.list_survey_videos(video.survey_id)
    _check_aborted(is_aborted)

    cached = download_and_hash_video(
        supabase_url=settings.supabase_url,
        service_role_key=settings.supabase_service_role_key.get_secret_value(),
        bucket=video.storage_bucket,
        storage_path=video.storage_path,
        video_id=str(video.id),
        worker_id=settings.worker_id,
        cache_dir=settings.worker_cache_dir,
        expected_sha256=video.sha256,
        cancel_check=is_aborted,
    )
    _check_aborted(is_aborted)

    if not wait_with_abort(settings.simulate_step_delay_seconds, is_aborted):
        raise JobCancelledError("Trabajo interrumpido durante extracción")

    run_id = str(job["run_id"])
    seg_idx = int(job["segment_index"])
    seg_start = float(job.get("segment_start_seconds") or 0.0)
    seg_end = float(
        job.get("segment_end_seconds")
        if job.get("segment_end_seconds") is not None
        else (video.duration_seconds or seg_start + 1.0)
    )
    if seg_end <= seg_start:
        seg_end = max(seg_start + 1.0, float(video.duration_seconds or seg_start + 1.0))

    thresholds = _resolve_quality_thresholds(settings, survey.quality_config)
    raw_video_start_utc = _resolve_video_start_utc(video, chapters)
    raw_survey_start_utc = (
        _resolve_video_start_utc(chapters[0], chapters) if chapters else raw_video_start_utc
    )

    gps_points, gps_source_used, _gps_cache_hit = _load_gps_points(
        survey=survey,
        video=video,
        video_path=cached.path,
        run_id=run_id,
        settings=settings,
    )
    _check_aborted(is_aborted)

    duration_for_stats = float(video.duration_seconds or max(seg_end, 0.0))
    sync = assess_gps_sync(
        gps_points,
        raw_video_start_utc,
        duration_for_stats,
        offset_seconds=survey.gps_time_offset_seconds,
        chapter_offset_seconds=video.time_offset_seconds,
        max_gap_seconds=settings.max_gps_gap_seconds,
    )

    if seg_idx == 0:
        if sync.warning:
            queue.log_event(
                org_id=job["org_id"],
                run_id=run_id,
                job_id=job["id"],
                from_status="procesando",
                to_status="procesando",
                message=sync.warning,
                metadata={
                    "gps_sync_status": sync.sync_status,
                    "video_start": sync.video_start_iso,
                    "video_end": sync.video_end_iso,
                    "gpx_start": sync.gpx_start_iso,
                    "gpx_end": sync.gpx_end_iso,
                    "suggested_offset_seconds": sync.suggested_offset_seconds,
                },
            )
        if gps_points and sync.effective_video_start_utc is not None:
            chapter_points = filter_points_for_window(
                gps_points,
                sync.effective_video_start_utc,
                duration_for_stats,
                offset_seconds=survey.gps_time_offset_seconds,
            )
            queue.update_video_and_survey_track(
                video.id,
                survey.id,
                video_track_wkt=build_linestring_wkt(chapter_points or gps_points),
                survey_track_wkt=build_linestring_wkt(gps_points),
                gps_source=gps_source_used,
            )

    pts_list = probe_video_frame_timestamps(cached.path, seg_start, seg_end)
    _check_aborted(is_aborted)

    discarded_stopped = 0
    discarded_blur = 0
    discarded_exposure = 0
    candidates: list[_CandidateFrame] = []

    effective_start_utc = sync.effective_video_start_utc
    has_gps_sync = bool(gps_points and effective_start_utc is not None)
    track_origin = (
        raw_survey_start_utc
        if raw_survey_start_utc is not None
        else (
            gps_points[0].timestamp_utc
            if (sync.anchored_without_video_clock and gps_points)
            else effective_start_utc
        )
    )

    last_selected_pos: InterpolatedPosition | None = None
    last_time_sampled_pts: float | None = None
    last_stopped_counted_pts: float | None = None
    saw_gps_match = False

    for pts in pts_list:
        captured_at = (
            effective_start_utc + timedelta(seconds=pts + survey.gps_time_offset_seconds)
            if effective_start_utc is not None
            else None
        )
        pos = (
            interpolate_position(
                gps_points,
                captured_at,
                max_gap_seconds=settings.max_gps_gap_seconds,
            )
            if has_gps_sync and captured_at is not None
            else None
        )

        if pos is not None:
            saw_gps_match = True
            if pos.speed_kmh < settings.stopped_speed_kmh:
                if (
                    last_stopped_counted_pts is None
                    or pts - last_stopped_counted_pts >= 1.0
                ):
                    discarded_stopped += 1
                    last_stopped_counted_pts = pts
                continue

            if last_selected_pos is None or (
                haversine_meters(
                    last_selected_pos.lat,
                    last_selected_pos.lon,
                    pos.lat,
                    pos.lon,
                )
                >= settings.sample_distance_meters
            ):
                cum_m = (
                    distance_along_track_meters(gps_points, track_origin, pos)
                    if track_origin is not None
                    else 0.0
                )
                candidates.append(
                    _CandidateFrame(
                        pts_seconds=pts,
                        pos=pos,
                        captured_at=captured_at,
                        cumulative_m=cum_m,
                    )
                )
                last_selected_pos = pos
                last_time_sampled_pts = pts
        else:
            if (
                last_time_sampled_pts is None
                or pts - last_time_sampled_pts >= settings.sample_interval_seconds_no_gps
            ):
                candidates.append(
                    _CandidateFrame(
                        pts_seconds=pts,
                        pos=None,
                        captured_at=captured_at,
                        cumulative_m=0.0,
                    )
                )
                last_time_sampled_pts = pts

    sampling_mode = "distance_3m" if saw_gps_match else "time_1s"

    candidate_by_pts = {round(c.pts_seconds, 4): c for c in candidates}
    target_pts = [c.pts_seconds for c in candidates]
    temp_extract_dir = Path(settings.worker_cache_dir) / f"extract_{run_id}_{seg_idx}"
    accepted_rows: list[dict[str, Any]] = []

    try:
        extracted_files = extract_frames_at_timestamps(
            cached.path,
            target_pts,
            temp_extract_dir,
            jpeg_quality=settings.jpeg_quality,
        )

        prev_gray_small: np.ndarray | None = None
        for file_item in extracted_files:
            _check_aborted(is_aborted)

            cand = candidate_by_pts.get(round(file_item.pts_seconds, 4))
            if cand is None and candidates:
                nearest = min(
                    candidates,
                    key=lambda c: abs(c.pts_seconds - file_item.pts_seconds),
                )
                if abs(nearest.pts_seconds - file_item.pts_seconds) <= 0.025:
                    cand = nearest
            if cand is None:
                continue

            jpeg_bytes = file_item.path.read_bytes()
            bgr = cv2.imdecode(np.frombuffer(jpeg_bytes, np.uint8), cv2.IMREAD_COLOR)
            if bgr is None:
                continue

            quality = evaluate_frame_quality(
                bgr,
                min_blur_variance=thresholds["min_blur_variance"],
                min_brightness=thresholds["min_brightness_mean"],
                max_brightness=thresholds["max_brightness_mean"],
                max_overexposed_ratio=thresholds["max_overexposed_ratio"],
            )
            if quality.discard_reason == "exposure":
                discarded_exposure += 1
                continue
            if quality.discard_reason == "blur":
                discarded_blur += 1
                continue

            if cand.pos is None:
                curr_gray_small = downsample_gray_for_motion(bgr)
                if is_visually_stopped(
                    prev_gray_small,
                    curr_gray_small,
                    threshold=settings.visual_stopped_mad_threshold,
                ):
                    discarded_stopped += 1
                    continue
                prev_gray_small = curr_gray_small

            frame_sha256 = sha256_bytes(jpeg_bytes)
            timestamp_ms = int(round(file_item.pts_seconds * 1000))
            survey_timestamp_ms = int(
                round((video.time_offset_seconds + file_item.pts_seconds) * 1000)
            )
            frame_storage_path = (
                f"{video.org_id}/{video.survey_id}/{run_id}/frame_{timestamp_ms:010d}.jpg"
            )
            # Fotogramas en caché local; solo los de evidencia suben a Storage en Hito 1.4+
            save_local_frame(settings.worker_cache_dir, run_id, timestamp_ms, jpeg_bytes)

            img_h, img_w = bgr.shape[:2]
            chainage_km = (
                estimate_chainage_km(
                    survey.km_from,
                    survey.km_to,
                    cand.cumulative_m,
                    direction=survey.direction,
                )
                if cand.pos is not None
                else None
            )
            pos_conf = compute_position_confidence(
                cand.pos is not None,
                cand.pos.gap_seconds if cand.pos is not None else None,
                anchored_without_video_clock=sync.anchored_without_video_clock,
            )

            accepted_rows.append(
                {
                    "org_id": video.org_id,
                    "survey_id": video.survey_id,
                    "video_id": video.id,
                    "run_id": run_id,
                    "frame_index": timestamp_ms,
                    "timestamp_ms": timestamp_ms,
                    "survey_timestamp_ms": survey_timestamp_ms,
                    "storage_path": frame_storage_path,
                    "sha256": frame_sha256,
                    "width": int(img_w),
                    "height": int(img_h),
                    "file_size_bytes": len(jpeg_bytes),
                    "is_uploaded_evidence": False,
                    "lon": cand.pos.lon if cand.pos is not None else None,
                    "lat": cand.pos.lat if cand.pos is not None else None,
                    "speed_kmh": cand.pos.speed_kmh if cand.pos is not None else None,
                    "heading_deg": cand.pos.heading_deg if cand.pos is not None else None,
                    "chainage_km": chainage_km,
                    "chainage_is_estimated": True,
                    "position_confidence": pos_conf,
                    "blur_score": round(quality.blur_score, 4),
                    "brightness_mean": round(quality.brightness_mean, 4),
                    "captured_at": cand.captured_at,
                }
            )
    finally:
        shutil.rmtree(temp_extract_dir, ignore_errors=True)

    inserted = queue.insert_video_frames(accepted_rows)
    segment_stats = {
        "extracted": inserted,
        "discarded_blur": discarded_blur,
        "discarded_exposure": discarded_exposure,
        "discarded_stopped": discarded_stopped,
    }
    resolved_gps_source = (
        gps_source_used if (saw_gps_match or gps_points) else "none"
    )
    run_gps_meta = {
        "gps_source": resolved_gps_source,
        "sampling_mode": sampling_mode,
        "gps_coverage_pct": sync.gps_coverage_pct,
        "max_gps_gap_seconds": sync.max_gps_gap_seconds,
        "gps_time_offset_seconds": round(survey.gps_time_offset_seconds, 3),
        "gps_sync_status": sync.sync_status,
        "gps_warning": sync.warning,
        "video_time_range": {"start": sync.video_start_iso, "end": sync.video_end_iso},
        "gpx_time_range": {"start": sync.gpx_start_iso, "end": sync.gpx_end_iso},
        "suggested_offset_seconds": sync.suggested_offset_seconds,
        "thresholds_used": thresholds,
    }
    queue.record_segment_quality_summary(run_id, seg_idx, segment_stats, run_gps_meta)

    next_jobs = [
        {
            "job_type": "detect_defects",
            "segment_index": seg_idx,
            "segment_start_seconds": seg_start,
            "segment_end_seconds": seg_end,
            "idempotency_key": f"{run_id}:detect_defects:{seg_idx}",
            "payload": {
                "sha256": cached.sha256,
                "frames_extracted": inserted,
            },
        }
    ]

    queue.complete_job(
        job["id"],
        settings.worker_id,
        next_jobs=next_jobs,
        run_status="procesando",
        event_message=(
            f"Tramo {seg_idx}: {inserted} fotograma(s) en caché local "
            f"(modo={sampling_mode}, descartes: movidos={discarded_blur}, "
            f"exposición={discarded_exposure}, detenido={discarded_stopped})."
        ),
    )


def handle_detect_defects(
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    is_aborted: Callable[[], bool],
) -> None:
    """Stub hasta Hito 1.4: registra 'Paso no implementado todavía' y limpia video/GPX pesados."""
    _check_aborted(is_aborted)
    if not wait_with_abort(settings.simulate_step_delay_seconds, is_aborted):
        raise JobCancelledError("Trabajo interrumpido durante detección")

    run_id = str(job["run_id"])
    seg_idx = int(job["segment_index"])
    remaining = queue.count_pending_jobs(run_id, job["id"])

    queue.mark_job_not_implemented(
        job["id"],
        settings.worker_id,
        f"Paso no implementado todavía: detección automática en tramo {seg_idx} (Hito 1.4)",
    )

    if remaining == 0:
        video = queue.get_video_record(job["video_id"])
        cleanup_video_cache(
            settings.worker_cache_dir,
            sha256=video.sha256,
            video_id=str(video.id),
            run_id=run_id,
            remove_local_frames=False,
        )


def dispatch_job(
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    is_aborted: Callable[[], bool],
) -> None:
    job_type = job["job_type"]
    if job_type in ("validate_video", "process_video"):
        handle_validate_video(job, queue, settings, is_aborted)
    elif job_type == "extract_frames":
        handle_extract_frames(job, queue, settings, is_aborted)
    elif job_type == "detect_defects":
        handle_detect_defects(job, queue, settings, is_aborted)
    else:
        raise ValueError(f"Tipo de trabajo desconocido: {job_type}")
