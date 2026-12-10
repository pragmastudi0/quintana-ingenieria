from __future__ import annotations

import hashlib
import shutil
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from vial_worker.chainage import (
    CalibrationError,
    ChainageCalibrationResult,
    GpxTrackIndex,
    MilestoneInput,
    calibrate_chainage,
    compare_with_route_milestones,
    evaluate_chainage_at_timestamp,
)
from vial_worker.config import WorkerSettings
from vial_worker.detector import (
    Detection,
    DetectorMetadata,
    ensure_detector_matches,
    load_detector,
)
from vial_worker.gps import (
    GpsPoint,
    GpsSyncAssessment,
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
from vial_worker.grouping import (
    FrameDetectionInput,
    detection_bbox_json,
    group_consecutive_detections,
)
from vial_worker.media import (
    extract_frames_at_timestamps,
    probe_video,
    probe_video_frame_timestamps,
)
from vial_worker.paint_segmenter import aggregate_paint_segments, load_paint_segmenter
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
    upload_derivative_video,
    upload_evidence_frame,
    wait_with_abort,
)
from vial_worker.video_labeler import generate_chainage_ass, render_labeled_video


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


def _calibration_reference_start(
    cal_row: dict[str, Any],
    chapters: list[VideoRecord],
    gps_points: list[GpsPoint],
) -> tuple[datetime | None, bool]:
    """Inicio (base de reloj, sin desfase) del video donde se marcaron los mojones.

    Auditoría A-04: el instante mm:ss del mojón es relativo al video de la calibración
    (`video_id`), no al capítulo que se está procesando. Calibraciones viejas sin `video_id`
    usan el primer capítulo, que es el que mostraba la web.
    """
    ref_id = cal_row.get("video_id")
    ref: VideoRecord | None
    if ref_id is not None:
        ref = next((c for c in chapters if str(c.id) == str(ref_id)), None)
        if ref is None:
            raise CalibrationError(
                "El video de referencia de los mojones no pertenece a este relevamiento."
            )
    else:
        ref = min(chapters, key=lambda c: c.chapter_index) if chapters else None
    if ref is None:
        return None, False
    raw = _resolve_video_start_utc(ref, chapters)
    if raw is not None:
        return raw, False
    if gps_points:
        # Igual que assess_gps_sync sin reloj de video: inicio del GPX + capítulos previos.
        anchored = gps_points[0].timestamp_utc + timedelta(
            seconds=max(0.0, ref.time_offset_seconds)
        )
        return anchored, True
    return None, False


def _survey_track_origin_utc(
    raw_survey_start_utc: datetime | None,
    *,
    gps_points: list[GpsPoint],
    sync: GpsSyncAssessment,
    offset_seconds: float,
) -> datetime | None:
    """Instante GPS del inicio del relevamiento (auditoría A-09: incluye el desfase)."""
    if raw_survey_start_utc is not None:
        base: datetime | None = raw_survey_start_utc
    elif sync.anchored_without_video_clock and gps_points:
        base = gps_points[0].timestamp_utc
    else:
        base = sync.effective_video_start_utc
    if base is None:
        return None
    return base + timedelta(seconds=float(offset_seconds))


def _segment_bounds(job: dict[str, Any], video: VideoRecord) -> tuple[float, float]:
    """Segundos [inicio, fin) del segmento. Sin duración conocida no se procesa (B-07)."""
    seg_start = float(job.get("segment_start_seconds") or 0.0)
    raw_end = job.get("segment_end_seconds")
    if raw_end is not None and float(raw_end) > seg_start:
        return seg_start, float(raw_end)
    if video.duration_seconds is None:
        raise ValueError(
            "El video no tiene duración registrada; no se puede segmentar sin leerla primero "
            "(antes se procesaba solo el primer segundo)."
        )
    return seg_start, max(seg_start + 1.0, float(video.duration_seconds))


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


def _resolve_active_calibration(
    *,
    queue: QueueClient,
    survey: SurveyRecord,
    gps_points: list[GpsPoint],
    sync_effective_start: datetime | None,
    sync_assumed_start: bool,
    settings: WorkerSettings,
    run_id: str | None = None,
    job_id: str | None = None,
    log_warnings: bool = False,
    chapters: list[VideoRecord] | None = None,
) -> tuple[GpxTrackIndex | None, ChainageCalibrationResult | None, dict[str, Any] | None]:
    """Resuelve GPX track index + calibración activa de mojones de referencia si existe."""
    if len(gps_points) < 2:
        return None, None, None
    cal_row = queue.get_active_chainage_calibration(survey.id)
    if not cal_row or not cal_row.get("milestones"):
        return GpxTrackIndex(gps_points), None, None

    gpx_index = GpxTrackIndex(gps_points)
    inputs: list[MilestoneInput] = []
    for m in cal_row["milestones"]:
        inputs.append(
            MilestoneInput(
                slot=m["slot"],
                km=float(m["km"]),
                method=m["method"],
                video_time_seconds=(
                    float(m["video_time_seconds"])
                    if m.get("video_time_seconds") is not None
                    else None
                ),
                ahead_offset_meters=float(m.get("ahead_offset_meters") or 0.0),
                lat=float(m["lat"]) if m.get("lat") is not None else None,
                lon=float(m["lon"]) if m.get("lon") is not None else None,
            )
        )

    if chapters:
        ref_start, ref_assumed = _calibration_reference_start(cal_row, chapters, gps_points)
    else:
        ref_start, ref_assumed = sync_effective_start, False

    tol = float(cal_row.get("factor_tolerance") or settings.chainage_factor_tolerance)
    cal_res = calibrate_chainage(
        gpx_index,
        inputs,
        direction=cal_row["direction"],
        effective_video_start_utc=ref_start,
        gps_time_offset_seconds=float(survey.gps_time_offset_seconds),
        sync_assumed_start=sync_assumed_start or ref_assumed,
        max_gps_gap_seconds=settings.max_gps_gap_seconds,
        factor_tolerance=tol,
    )

    warnings = list(cal_res.warnings)
    route_cmp: dict[str, Any] | None = None
    if survey.route_has_axis and survey.route_id is not None:
        ref_samples: list[tuple[float, float, float]] = []
        for rm in cal_res.milestones:
            km_ref, _, _ = cal_res.evaluate_at_distance(rm.track_distance_m)
            ref_samples.append((km_ref, rm.lat, rm.lon))
        route_thresh = float(
            cal_row.get("route_diff_threshold_m") or settings.route_milestone_diff_threshold_m
        )
        route_cmp = compare_with_route_milestones(
            ref_samples,
            lambda lon_v, lat_v: queue.project_point_on_route(
                survey.route_id, lon=lon_v, lat=lat_v  # type: ignore[arg-type]
            ).chainage_km,
            threshold_m=route_thresh,
        )
        if route_cmp and route_cmp.get("warning"):
            warnings.append(str(route_cmp["warning"]))

    if log_warnings:
        queue.update_calibration_analysis(
            cal_row["id"],
            correction_factor=cal_res.correction_factor,
            sync_assumed_start=sync_assumed_start,
            suggested_offset_seconds=cal_res.suggested_offset_seconds,
            warnings=warnings,
            route_comparison=route_cmp,
        )
        if run_id and job_id and warnings:
            queue.log_event(
                org_id=str(survey.org_id),
                run_id=run_id,
                job_id=job_id,
                from_status="procesando",
                to_status="procesando",
                message=" · ".join(warnings),
                metadata={
                    "calibration_id": str(cal_row["id"]),
                    "calibration_version": int(cal_row["version"]),
                    "correction_factor": cal_res.correction_factor,
                    "suggested_offset_seconds": cal_res.suggested_offset_seconds,
                },
            )

    return gpx_index, cal_res, cal_row


def _load_gps_points(
    *,
    survey: SurveyRecord,
    video: VideoRecord,
    video_path: Path,
    run_id: str,
    settings: WorkerSettings,
    queue: QueueClient,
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
        # Auditoría B-03: se registra (o verifica) el sha del GPX realmente usado.
        queue.record_gps_sha256(
            str(survey.id), survey.external_gps_path, hashlib.sha256(raw_bytes).hexdigest()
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
            "job_type": "render_labeled_video",
            "segment_index": 0,
            "segment_start_seconds": 0.0,
            "segment_end_seconds": float(effective_duration or 0.0),
            "idempotency_key": f"{run_id}:render_labeled_video:0",
            "payload": {
                "sha256": sha256,
                "duration_seconds": effective_duration,
            },
        },
        *[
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
        ],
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
    seg_start, seg_end = _segment_bounds(job, video)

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
        queue=queue,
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

    gpx_index: GpxTrackIndex | None = None
    cal_res: ChainageCalibrationResult | None = None
    cal_row: dict[str, Any] | None = None
    try:
        gpx_index, cal_res, cal_row = _resolve_active_calibration(
            queue=queue,
            survey=survey,
            gps_points=gps_points,
            sync_effective_start=sync.effective_video_start_utc,
            sync_assumed_start=sync.anchored_without_video_clock,
            settings=settings,
            run_id=run_id,
            job_id=str(job["id"]),
            log_warnings=(seg_idx == 0),
            chapters=chapters,
        )
    except CalibrationError as cal_exc:
        raise ValueError(f"Error en mojones de referencia: {cal_exc}") from cal_exc

    pts_list = probe_video_frame_timestamps(cached.path, seg_start, seg_end)
    _check_aborted(is_aborted)

    discarded_stopped = 0
    discarded_blur = 0
    discarded_exposure = 0
    off_route_frames = 0
    candidates: list[_CandidateFrame] = []

    effective_start_utc = sync.effective_video_start_utc
    has_gps_sync = bool(gps_points and effective_start_utc is not None)
    track_origin = _survey_track_origin_utc(
        raw_survey_start_utc,
        gps_points=gps_points,
        sync=sync,
        offset_seconds=survey.gps_time_offset_seconds,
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
            axis_distance_m: float | None = None
            is_off_route = False
            detected_direction: str | None = None

            is_extrapolated_ref = False
            if (
                cal_res is not None
                and gpx_index is not None
                and cand.pos is not None
                and cand.captured_at is not None
            ):
                ref_eval = evaluate_chainage_at_timestamp(
                    gpx_index,
                    cal_res,
                    cand.captured_at,
                    max_gps_gap_seconds=settings.max_gps_gap_seconds,
                )
                chainage_km = ref_eval.chainage_km
                pos_conf = ref_eval.position_confidence
                is_extrapolated_ref = ref_eval.is_extrapolated
                if survey.route_has_axis and survey.route_id is not None:
                    max_dist_m = float(
                        survey.quality_config.get("off_route_threshold_m")
                        or survey.off_route_threshold_m
                        or settings.off_route_threshold_m
                    )
                    lrs = queue.project_point_on_route(
                        survey.route_id,
                        lon=cand.pos.lon,
                        lat=cand.pos.lat,
                        heading_deg=cand.pos.heading_deg,
                        max_distance_m=max_dist_m,
                    )
                    axis_distance_m = lrs.axis_distance_m
                    is_off_route = lrs.is_off_route
                    detected_direction = lrs.detected_direction
                    if is_off_route:
                        off_route_frames += 1
            elif (
                cand.pos is not None
                and survey.route_has_axis
                and survey.route_id is not None
            ):
                max_dist_m = float(
                    survey.quality_config.get("off_route_threshold_m")
                    or survey.off_route_threshold_m
                    or settings.off_route_threshold_m
                )
                lrs = queue.project_point_on_route(
                    survey.route_id,
                    lon=cand.pos.lon,
                    lat=cand.pos.lat,
                    heading_deg=cand.pos.heading_deg,
                    max_distance_m=max_dist_m,
                )
                chainage_km = lrs.chainage_km
                pos_conf = lrs.position_confidence
                axis_distance_m = lrs.axis_distance_m
                is_off_route = lrs.is_off_route
                detected_direction = lrs.detected_direction
                if is_off_route:
                    off_route_frames += 1
            else:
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
                    "axis_distance_m": axis_distance_m,
                    "is_off_route": is_off_route,
                    "detected_direction": detected_direction,
                    "blur_score": round(quality.blur_score, 4),
                    "brightness_mean": round(quality.brightness_mean, 4),
                    "captured_at": cand.captured_at,
                    "_is_extrapolated_ref": is_extrapolated_ref,
                }
            )
    finally:
        shutil.rmtree(temp_extract_dir, ignore_errors=True)

    inserted = queue.insert_video_frames(accepted_rows)
    if cal_row is not None and accepted_rows:
        id_map = queue.list_frame_ids_by_index(
            run_id, [int(r["frame_index"]) for r in accepted_rows]
        )
        ver_rows = [
            {
                "org_id": r["org_id"],
                "calibration_id": cal_row["id"],
                "frame_id": id_map[int(r["frame_index"])],
                "chainage_km": r["chainage_km"],
                "position_confidence": r["position_confidence"],
                "is_extrapolated": bool(r.get("_is_extrapolated_ref", False)),
            }
            for r in accepted_rows
            if int(r["frame_index"]) in id_map
        ]
        queue.insert_frame_chainage_versions(ver_rows)
    segment_stats = {
        "extracted": inserted,
        "discarded_blur": discarded_blur,
        "discarded_exposure": discarded_exposure,
        "discarded_stopped": discarded_stopped,
        "off_route_frames": off_route_frames,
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


def _detection_frame_key(
    video_id: Any, row: dict[str, Any], seg_idx: int, seq_idx: int, simulated: bool
) -> str:
    if simulated:
        # Clave secuencial determinista para agrupar bursts simulados en prueba local
        return f"{video_id}:{row['frame_index']}:{seq_idx}"
    return f"{video_id}:{row['sha256']}:{seg_idx}:{seq_idx}"


def _local_frame_path(settings: WorkerSettings, run_id: str, timestamp_ms: int) -> Path:
    return Path(settings.worker_cache_dir) / "frames" / run_id / f"frame_{timestamp_ms:010d}.jpg"


def _row_to_frame_input(row: dict[str, Any], detections: list[Detection]) -> FrameDetectionInput:
    return FrameDetectionInput(
        frame_id=row["id"],
        frame_index=int(row["frame_index"]),
        timestamp_ms=int(row["timestamp_ms"]),
        survey_timestamp_ms=int(row["survey_timestamp_ms"]),
        storage_path=row["storage_path"],
        sha256=row["sha256"],
        width=int(row["width"] or 0),
        height=int(row["height"] or 0),
        lat=float(row["lat"]) if row["lat"] is not None else None,
        lon=float(row["lon"]) if row["lon"] is not None else None,
        chainage_km=float(row["chainage_km"]) if row["chainage_km"] is not None else None,
        chainage_is_estimated=bool(row["chainage_is_estimated"]),
        position_confidence=row["position_confidence"],
        captured_at=row["captured_at"],
        blur_score=float(row["blur_score"] or 0.0),
        detections=detections,
    )


def _group_run_observations(
    *,
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    run_id: str,
    video: VideoRecord,
    det_meta: DetectorMetadata,
    is_aborted: Callable[[], bool],
) -> tuple[int, int]:
    """Auditoría A-07 / B-06: agrupa una sola vez las detecciones de toda la corrida.

    Devuelve (observaciones insertadas, evidencias subidas).
    """
    rows = queue.list_run_frames_with_detections(run_id)
    frames: list[FrameDetectionInput] = []
    lrs_by_frame: dict[str, tuple[float | None, bool, str | None]] = {}
    for row in rows:
        dets = [
            Detection(
                str(d["rdd_code"]),
                str(d["class_code"]),
                str(d["indicator_group"]),
                float(d["confidence"]),
                (
                    int(d["bbox_xyxy"][0]),
                    int(d["bbox_xyxy"][1]),
                    int(d["bbox_xyxy"][2]),
                    int(d["bbox_xyxy"][3]),
                ),
                d.get("proposed_severity"),
            )
            for d in (row["detections"] or [])
        ]
        frames.append(_row_to_frame_input(row, dets))
        lrs_by_frame[str(row["id"])] = (
            float(row["axis_distance_m"]) if row.get("axis_distance_m") is not None else None,
            bool(row.get("is_off_route", False)),
            row.get("detected_direction"),
        )

    grouped = group_consecutive_detections(
        frames,
        max_distance_m=settings.group_max_distance_meters,
        max_frame_gap=settings.group_max_frame_gap,
        max_time_gap_ms=settings.group_max_time_gap_ms,
        max_length_m=settings.group_max_length_meters,
    )

    service_key = settings.supabase_service_role_key.get_secret_value()
    uploaded_frame_ids: set[str] = set()
    det_counter_by_frame: dict[str, int] = {}
    obs_rows: list[dict[str, Any]] = []
    for group in grouped:
        _check_aborted(is_aborted)
        rep = group.representative_frame
        rep_id_str = str(rep.frame_id)
        if rep_id_str not in uploaded_frame_ids:
            local_jpeg = _local_frame_path(settings, run_id, rep.timestamp_ms)
            if not local_jpeg.is_file():
                # Auditoría A-06: sin el JPEG no hay evidencia; se falla y se reintenta.
                raise RuntimeError(
                    f"Falta el fotograma local {local_jpeg.name} elegido como evidencia; "
                    "no se puede subir la evidencia de la observación."
                )
            upload_evidence_frame(
                supabase_url=settings.supabase_url,
                service_role_key=service_key,
                storage_path=rep.storage_path,
                jpeg_bytes=local_jpeg.read_bytes(),
            )
            queue.mark_frame_uploaded_evidence(rep.frame_id)
            uploaded_frame_ids.add(rep_id_str)

        det_idx = det_counter_by_frame.get(rep_id_str, 0)
        det_counter_by_frame[rep_id_str] = det_idx + 1
        det = group.detection
        axis_dist_m, is_off_route, detected_dir = lrs_by_frame.get(
            rep_id_str, (None, False, None)
        )
        first = group.first_frame or rep
        last = group.last_frame or rep
        obs_rows.append(
            {
                "org_id": video.org_id,
                "survey_id": video.survey_id,
                "video_id": video.id,
                "run_id": run_id,
                "frame_id": rep.frame_id,
                "detection_index": det_idx,
                "indicator_group": det.indicator_group,
                "class_code": det.class_code,
                "proposed_severity": det.proposed_severity,
                "confidence": det.confidence,
                "bbox": detection_bbox_json(det),
                "metrics": {
                    "rdd_code": det.rdd_code,
                    "grouped_frames_count": group.grouped_frames_count,
                    "group_first_frame_id": str(first.frame_id),
                    "group_last_frame_id": str(last.frame_id),
                    "group_length_m": (
                        round(group.length_m, 2) if group.length_m is not None else None
                    ),
                    "is_simulated": det_meta.is_simulated,
                    "timestamp_ms": rep.timestamp_ms,
                    "frame_width": rep.width,
                    "frame_height": rep.height,
                    "axis_distance_m": axis_dist_m,
                    "is_off_route": is_off_route,
                    "detected_direction": detected_dir,
                },
                "lon": rep.lon,
                "lat": rep.lat,
                "chainage_km": rep.chainage_km,
                "chainage_start_km": group.chainage_start_km,
                "chainage_end_km": group.chainage_end_km,
                "chainage_is_estimated": True,
                "position_confidence": rep.position_confidence,
                "axis_distance_m": axis_dist_m,
                "is_off_route": is_off_route,
                "detected_direction": detected_dir,
                "observed_at": rep.captured_at,
                "model_name": det_meta.model_name,
                "model_version": det_meta.model_version,
            }
        )

    inserted = queue.insert_observations(obs_rows)
    return inserted, len(uploaded_frame_ids)


def handle_detect_defects(
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    is_aborted: Callable[[], bool],
) -> None:
    """Detecta deterioros de un tramo; el último tramo en terminar agrupa la corrida entera."""
    _check_aborted(is_aborted)
    if not wait_with_abort(settings.simulate_step_delay_seconds, is_aborted):
        raise JobCancelledError("Trabajo interrumpido durante detección")

    run_id = str(job["run_id"])
    seg_idx = int(job["segment_index"])
    run = queue.get_run_record(run_id)
    video = queue.get_video_record(job["video_id"])

    seg_start = float(job.get("segment_start_seconds") or 0.0)
    raw_end = job.get("segment_end_seconds")
    seg_end = float(raw_end) if raw_end is not None else None
    is_final_segment = seg_end is None or (
        video.duration_seconds is not None and seg_end >= float(video.duration_seconds) - 0.1
    )

    start_ms = int(round(seg_start * 1000))
    end_ms = None if is_final_segment else int(round(seg_end * 1000))

    # Auditoría M-13: el detector queda fijo por corrida (nombre y versión de processing_runs).
    detector = load_detector(
        settings,
        requested_model_name=run.model_name,
        requested_model_version=run.model_version,
    )
    det_meta = detector.metadata
    ensure_detector_matches(
        det_meta,
        requested_model_name=run.model_name,
        requested_model_version=run.model_version,
    )
    paint_segmenter = load_paint_segmenter(settings)
    paint_meta = paint_segmenter.metadata
    survey = queue.get_survey_record(video.survey_id)

    if seg_idx == 0 and paint_meta.fallback_reason:
        queue.log_event(
            org_id=job["org_id"],
            run_id=run_id,
            job_id=job["id"],
            from_status="procesando",
            to_status="procesando",
            message=paint_meta.fallback_reason,
            metadata={
                "paint_segmenter_mode": "mock" if paint_meta.is_simulated else "classic",
                "fallback": True,
            },
        )

    segment_frames = queue.list_run_frames_for_segment(run_id, start_ms, end_ms)
    detection_rows: list[dict[str, Any]] = []
    paint_rows: list[dict[str, Any]] = []
    t_det_start = time.monotonic()

    for seq_idx, row in enumerate(segment_frames):
        _check_aborted(is_aborted)
        ts_ms = int(row["timestamp_ms"])
        local_jpeg = _local_frame_path(settings, run_id, ts_ms)
        # Auditoría A-06: un fotograma listado y ausente no se saltea en silencio.
        if not local_jpeg.is_file():
            raise RuntimeError(
                f"Falta el fotograma local {local_jpeg.name} del tramo {seg_idx}; "
                "la detección no puede seguir sin él."
            )
        bgr = cv2.imdecode(np.fromfile(str(local_jpeg), dtype=np.uint8), cv2.IMREAD_COLOR)
        if bgr is None:
            raise RuntimeError(
                f"No se pudo leer el fotograma local {local_jpeg.name} del tramo {seg_idx}."
            )

        frame_key = _detection_frame_key(video.id, row, seg_idx, seq_idx, det_meta.is_simulated)
        detections = detector.detect(bgr, frame_key=frame_key)
        for det_idx, det in enumerate(detections):
            detection_rows.append(
                {
                    "org_id": video.org_id,
                    "run_id": run_id,
                    "frame_id": row["id"],
                    "detection_index": det_idx,
                    "rdd_code": det.rdd_code,
                    "class_code": det.class_code,
                    "indicator_group": det.indicator_group,
                    "confidence": det.confidence,
                    "bbox_xyxy": det.bbox_xyxy,
                    "proposed_severity": det.proposed_severity,
                    "model_name": det_meta.model_name,
                    "model_version": det_meta.model_version,
                }
            )
        paint_res = paint_segmenter.segment(
            bgr, frame_key=f"{video.id}:{row['frame_index']}:{seq_idx}"
        )
        paint_rows.append(
            {
                "org_id": video.org_id,
                "survey_id": video.survey_id,
                "video_id": video.id,
                "run_id": run_id,
                "frame_id": row["id"],
                "mask_width": paint_res.mask_width,
                "mask_height": paint_res.mask_height,
                "mask_zlib": paint_res.mask_zlib,
                "mask_sha256": paint_res.mask_sha256,
                "edge_line_continuity_pct": paint_res.edge_line_continuity_pct,
                "edge_left_pct": paint_res.edge_left_pct,
                "edge_right_pct": paint_res.edge_right_pct,
                "center_line_continuity_pct": paint_res.center_line_continuity_pct,
                "other_marking_continuity_pct": paint_res.other_marking_continuity_pct,
                "estimation_note": paint_res.estimation_note,
                "is_simulated": paint_meta.is_simulated,
                "model_name": paint_meta.model_name,
                "model_version": paint_meta.model_version,
                "license_status": paint_meta.license_status,
            }
        )

    queue.insert_frame_detections(detection_rows)
    queue.insert_frame_paint_metrics(paint_rows)
    elapsed_ms = max(1, int(round((time.monotonic() - t_det_start) * 1000)))

    # Auditoría M-14 / B-06: la base elige, con la corrida bloqueada, un único trabajo que
    # agrupa todas las detecciones de la corrida (también las que cruzan el corte de tramos).
    must_group = queue.finish_detection_segment(job["id"], settings.worker_id)
    uploaded = 0
    if must_group:
        _inserted, uploaded = _group_run_observations(
            job=job,
            queue=queue,
            settings=settings,
            run_id=run_id,
            video=video,
            det_meta=det_meta,
            is_aborted=is_aborted,
        )
        paint_seg_count = 0
        if survey.route_id is not None:
            metric_rows = queue.list_run_paint_metrics_with_chainage(run_id)
            agg_rows = aggregate_paint_segments(
                metric_rows, segment_length_m=settings.paint_segment_length_m
            )
            agg_payload = [
                {
                    "org_id": video.org_id,
                    "survey_id": video.survey_id,
                    "route_id": survey.route_id,
                    "run_id": run_id,
                    "direction": survey.direction,
                    "is_simulated": paint_meta.is_simulated,
                    "model_name": paint_meta.model_name,
                    "model_version": paint_meta.model_version,
                    **item,
                }
                for item in agg_rows
            ]
            paint_seg_count = queue.upsert_paint_segment_aggregates(agg_payload)
        queue.update_run_paint_summary(
            run_id,
            paint_model_name=paint_meta.model_name,
            paint_model_version=paint_meta.model_version,
            paint_is_simulated=paint_meta.is_simulated,
            paint_segments_count=paint_seg_count,
            paint_notice=paint_meta.fallback_reason,
        )
        queue.log_event(
            org_id=job["org_id"],
            run_id=run_id,
            job_id=job["id"],
            from_status="procesando",
            to_status="analisis_geoespacial",
            message="Consolidando observaciones agrupadas e índices geoespaciales",
        )

    total_obs_count = queue.update_run_detection_metrics(
        run_id,
        segment_index=seg_idx,
        license_status=det_meta.license_status,
        processing_ms_delta=elapsed_ms,
        detector_mode="simulated" if det_meta.is_simulated else "onnx",
        detector_notice=det_meta.fallback_reason,
        confidence_threshold=det_meta.confidence_threshold,
    )

    if must_group:
        message = (
            f"Tramo {seg_idx} completado y corrida agrupada: sin observaciones detectadas."
            if total_obs_count == 0
            else (
                f"Tramo {seg_idx} completado y corrida agrupada: {total_obs_count} "
                f"observación(es) lista(s) para revisión profesional ({uploaded} evidencia(s) "
                "subida(s))."
            )
        )
    else:
        message = (
            f"Tramo {seg_idx} analizado: {len(detection_rows)} detección(es); se agrupan al "
            "terminar todos los tramos."
        )
    queue.complete_job(
        job["id"],
        settings.worker_id,
        next_jobs=[],
        event_message=message,
        settle_run=True,
    )
    if queue.get_run_record(run_id).status == "revision_pendiente":
        cleanup_video_cache(
            settings.worker_cache_dir,
            sha256=video.sha256,
            video_id=str(video.id),
            run_id=run_id,
            remove_local_frames=True,
        )


def handle_render_labeled_video(
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    is_aborted: Callable[[], bool],
) -> None:
    """Genera copia derivada 1080p H.264 con rótulo de progresiva en una pasada FFmpeg."""
    _check_aborted(is_aborted)
    run_id = str(job["run_id"])
    video = queue.get_video_record(job["video_id"])

    # Auditoría M-15: la fila de video_derivatives es inmutable. Si ya existe (un intento
    # anterior subió y registró el archivo), no se vuelve a generar ni a subir.
    if queue.get_video_derivative(run_id, "labeled_1080p_h264") is not None:
        _settle_render(job, queue, settings, run_id, video, "Video rotulado ya registrado.")
        return

    survey = queue.get_survey_record(video.survey_id)
    chapters = queue.list_survey_videos(video.survey_id)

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

    probe = probe_video(cached.path)
    duration_s = float(probe.duration_seconds or video.duration_seconds or 1.0)
    raw_video_start_utc = _resolve_video_start_utc(video, chapters)
    gps_points, _gps_src, _ = _load_gps_points(
        survey=survey,
        video=video,
        video_path=cached.path,
        run_id=run_id,
        settings=settings,
        queue=queue,
    )
    sync = assess_gps_sync(
        gps_points,
        raw_video_start_utc,
        duration_s,
        offset_seconds=survey.gps_time_offset_seconds,
        chapter_offset_seconds=video.time_offset_seconds,
        max_gap_seconds=settings.max_gps_gap_seconds,
    )

    cal_res: ChainageCalibrationResult | None = None
    cal_row: dict[str, Any] | None = None
    try:
        _, cal_res, cal_row = _resolve_active_calibration(
            queue=queue,
            survey=survey,
            gps_points=gps_points,
            sync_effective_start=sync.effective_video_start_utc,
            sync_assumed_start=sync.anchored_without_video_clock,
            settings=settings,
            run_id=run_id,
            job_id=str(job["id"]),
            log_warnings=False,
            chapters=chapters,
        )
    except CalibrationError as cal_exc:
        raise ValueError(f"Error en mojones para video rotulado: {cal_exc}") from cal_exc

    route_label = (
        f"{survey.route_code} – {survey.route_name}".strip(" –")
        if (survey.route_code or survey.route_name)
        else "Ruta"
    )
    ass_content = generate_chainage_ass(
        duration_seconds=duration_s,
        route_label=route_label,
        direction=survey.direction,
        source_sha256=cached.sha256,
        effective_video_start_utc=sync.effective_video_start_utc,
        gps_time_offset_seconds=survey.gps_time_offset_seconds,
        gps_points=gps_points,
        calibration=cal_res,
        km_from=survey.km_from,
        km_to=survey.km_to,
        sync_assumed_start=sync.anchored_without_video_clock,
        max_gps_gap_seconds=settings.max_gps_gap_seconds,
    )

    out_path = Path(settings.worker_cache_dir) / f"deriv_{run_id}.mp4"
    # M-15: ruta única por trabajo e intento; nunca se sobrescribe un derivado ya subido.
    attempt = int(job.get("attempts") or 1)
    storage_path = (
        f"{video.org_id}/{video.survey_id}/{run_id}/"
        f"labeled_1080p-{str(job['id'])[:8]}-a{attempt}.mp4"
    )
    service_key = settings.supabase_service_role_key.get_secret_value()

    def _on_progress(pct: int) -> None:
        try:
            queue.renew_job_lease(
                job["id"],
                settings.worker_id,
                lease_seconds=settings.lease_seconds,
                progress_pct=pct,
            )
        except Exception:
            pass

    try:
        rendered = render_labeled_video(
            input_path=cached.path,
            output_path=out_path,
            ass_content=ass_content,
            src_width=probe.width,
            src_height=probe.height,
            duration_seconds=duration_s,
            crf=settings.video_label_crf,
            preset=settings.video_label_preset,
            max_width=settings.video_label_max_width,
            is_aborted=is_aborted,
            on_progress=_on_progress,
        )
        _check_aborted(is_aborted)

        upload_derivative_video(
            supabase_url=settings.supabase_url,
            service_role_key=service_key,
            storage_path=storage_path,
            file_path=rendered.output_path,
        )
        queue.insert_video_derivative(
            {
                "org_id": video.org_id,
                "survey_id": video.survey_id,
                "run_id": run_id,
                "source_video_id": video.id,
                "source_sha256": cached.sha256,
                "calibration_id": cal_row["id"] if cal_row else None,
                "derivative_type": "labeled_1080p_h264",
                "storage_bucket": "survey-derivatives",
                "storage_path": storage_path,
                "sha256": rendered.sha256,
                "file_size_bytes": rendered.file_size_bytes,
                "width": rendered.width,
                "height": rendered.height,
                "duration_seconds": round(rendered.duration_seconds, 3),
                "crf": rendered.crf,
                "encoding_ms": rendered.encoding_ms,
                "metadata": {
                    "route_label": route_label,
                    "direction": survey.direction,
                    "sync_assumed_start": sync.anchored_without_video_clock,
                    "calibration_mode": cal_res.mode if cal_res else "gpx_fallback",
                    "correction_factor": cal_res.correction_factor if cal_res else 1.0,
                },
            }
        )
    except InterruptedError as exc:
        raise JobCancelledError(str(exc)) from exc
    finally:
        out_path.unlink(missing_ok=True)

    _settle_render(
        job,
        queue,
        settings,
        run_id,
        video,
        (
            f"Video rotulado 1080p H.264 generado en {rendered.encoding_ms / 1000.0:.1f} s "
            f"({rendered.file_size_bytes / (1024 * 1024):.1f} MB, "
            f"SHA-256 {rendered.sha256[:12]}…)."
        ),
    )


def _settle_render(
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    run_id: str,
    video: VideoRecord,
    message: str,
) -> None:
    # Auditoría M-14: la base decide si era el último trabajo, con la corrida bloqueada.
    queue.complete_job(
        job["id"],
        settings.worker_id,
        next_jobs=[],
        event_message=message,
        settle_run=True,
    )
    if queue.get_run_record(run_id).status == "revision_pendiente":
        cleanup_video_cache(
            settings.worker_cache_dir,
            sha256=video.sha256,
            video_id=str(video.id),
            run_id=run_id,
            remove_local_frames=True,
        )


def handle_recalculate_chainage(
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    is_aborted: Callable[[], bool],
) -> None:
    """Recalcula progresivas en frame_chainage_versions cuando cambia la calibración."""
    _check_aborted(is_aborted)
    run_id = str(job["run_id"])
    run = queue.get_run_record(run_id)
    video = queue.get_video_record(job["video_id"])
    survey = queue.get_survey_record(video.survey_id)
    chapters = queue.list_survey_videos(video.survey_id)
    if not survey.external_gps_path:
        queue.complete_job(
            job["id"],
            settings.worker_id,
            next_jobs=[],
            run_status=run.status,
            event_message="Sin GPX externo para recalcular progresivas.",
        )
        return

    gpx_bytes, _ = download_and_cache_gps(
        supabase_url=settings.supabase_url,
        service_role_key=settings.supabase_service_role_key.get_secret_value(),
        storage_path=survey.external_gps_path,
        run_id=f"recalc-{run_id}",
        cache_dir=settings.worker_cache_dir,
    )
    queue.record_gps_sha256(
        str(survey.id), survey.external_gps_path, hashlib.sha256(gpx_bytes).hexdigest()
    )
    gps_points = parse_gpx(gpx_bytes.decode("utf-8", errors="ignore"))
    raw_video_start_utc = _resolve_video_start_utc(video, chapters)
    sync = assess_gps_sync(
        gps_points,
        raw_video_start_utc,
        float(video.duration_seconds or 0.0),
        offset_seconds=survey.gps_time_offset_seconds,
        chapter_offset_seconds=video.time_offset_seconds,
        max_gap_seconds=settings.max_gps_gap_seconds,
    )
    gpx_index, cal_res, cal_row = _resolve_active_calibration(
        queue=queue,
        survey=survey,
        gps_points=gps_points,
        sync_effective_start=sync.effective_video_start_utc,
        sync_assumed_start=sync.anchored_without_video_clock,
        settings=settings,
        run_id=run_id,
        job_id=str(job["id"]),
        log_warnings=True,
        chapters=chapters,
    )
    if cal_res is None or cal_row is None or gpx_index is None:
        queue.complete_job(
            job["id"],
            settings.worker_id,
            next_jobs=[],
            run_status=run.status,
            event_message="No hay calibración activa aplicable para recálculo.",
        )
        return

    frames = queue.list_run_frames_for_calibration(run_id)
    ver_rows: list[dict[str, Any]] = []
    frame_updates: list[dict[str, Any]] = []
    for f in frames:
        _check_aborted(is_aborted)
        ts_sec = float(f["timestamp_ms"]) / 1000.0
        t_utc = (
            sync.effective_video_start_utc
            + timedelta(seconds=ts_sec + survey.gps_time_offset_seconds)
            if sync.effective_video_start_utc is not None
            else f.get("captured_at")
        )
        if t_utc is None:
            continue
        ev = evaluate_chainage_at_timestamp(
            gpx_index, cal_res, t_utc, max_gps_gap_seconds=settings.max_gps_gap_seconds
        )
        ver_rows.append(
            {
                "org_id": f["org_id"],
                "calibration_id": cal_row["id"],
                "frame_id": f["id"],
                "chainage_km": ev.chainage_km,
                "position_confidence": ev.position_confidence,
                "is_extrapolated": ev.is_extrapolated,
            }
        )
        frame_updates.append(
            {
                "frame_id": f["id"],
                "chainage_km": ev.chainage_km,
                "position_confidence": ev.position_confidence,
            }
        )

    queue.insert_frame_chainage_versions(ver_rows)
    queue.update_frame_chainages(frame_updates)
    queue.complete_job(
        job["id"],
        settings.worker_id,
        next_jobs=[],
        run_status=run.status,
        event_message=(
            f"Progresivas recalculadas (versión v{cal_row['version']}, "
            f"{len(ver_rows)} fotograma(s), f={cal_res.correction_factor:.4f})."
        ),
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
    elif job_type == "render_labeled_video":
        handle_render_labeled_video(job, queue, settings, is_aborted)
    elif job_type == "recalculate_chainage":
        handle_recalculate_chainage(job, queue, settings, is_aborted)
    else:
        raise ValueError(f"Tipo de trabajo desconocido: {job_type}")
