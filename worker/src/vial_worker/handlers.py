from __future__ import annotations

from collections.abc import Callable
from typing import Any

from vial_worker.config import WorkerSettings
from vial_worker.queue import QueueClient
from vial_worker.segments import build_time_segments
from vial_worker.storage import (
    JobCancelledError,
    cleanup_video_cache,
    download_and_hash_video,
    wait_with_abort,
)


def _check_aborted(is_aborted: Callable[[], bool]) -> None:
    if is_aborted():
        raise JobCancelledError("Trabajo cancelado o arrendamiento vencido")


def handle_validate_video(
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    is_aborted: Callable[[], bool],
) -> None:
    """Descarga/cachea el original, calcula SHA-256 en streaming y divide en tramos."""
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
    segments = build_time_segments(
        video.duration_seconds,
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
    queue.complete_job(
        job["id"],
        settings.worker_id,
        next_jobs=next_jobs,
        run_status="archivo_validado",
        event_message=(
            f"Archivo validado ({cache_label}, SHA-256 {sha256[:12]}…). "
            f"Dividido en {len(segments)} tramo(s)."
        ),
    )


def handle_extract_frames(
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    is_aborted: Callable[[], bool],
) -> None:
    """Stub preparado para Hito 1.3 (extracción por tramo reutilizando caché local)."""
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

    if not wait_with_abort(settings.simulate_step_delay_seconds, is_aborted):
        raise JobCancelledError("Trabajo interrumpido durante extracción")

    run_id = str(job["run_id"])
    seg_idx = int(job["segment_index"])
    start_sec = job.get("segment_start_seconds")
    end_sec = job.get("segment_end_seconds")
    next_jobs = [
        {
            "job_type": "detect_defects",
            "segment_index": seg_idx,
            "segment_start_seconds": float(start_sec) if start_sec is not None else None,
            "segment_end_seconds": float(end_sec) if end_sec is not None else None,
            "idempotency_key": f"{run_id}:detect_defects:{seg_idx}",
            "payload": {"sha256": cached.sha256},
        }
    ]

    queue.complete_job(
        job["id"],
        settings.worker_id,
        next_jobs=next_jobs,
        run_status="procesando",
        event_message=f"Tramo {seg_idx} preparado para extracción (Hito 1.3)",
    )


def handle_detect_defects(
    job: dict[str, Any],
    queue: QueueClient,
    settings: WorkerSettings,
    is_aborted: Callable[[], bool],
) -> None:
    """Stub preparado para Hito 1.4; al cerrar el último tramo limpia la caché."""
    _check_aborted(is_aborted)
    if not wait_with_abort(settings.simulate_step_delay_seconds, is_aborted):
        raise JobCancelledError("Trabajo interrumpido durante detección")

    run_id = str(job["run_id"])
    seg_idx = int(job["segment_index"])
    remaining = queue.count_pending_jobs(run_id, job["id"])

    if remaining == 0:
        video = queue.get_video_record(job["video_id"])
        queue.log_event(
            org_id=job["org_id"],
            run_id=run_id,
            job_id=job["id"],
            from_status="procesando",
            to_status="analisis_geoespacial",
            message="Consolidando tramos del relevamiento",
        )
        queue.complete_job(
            job["id"],
            settings.worker_id,
            next_jobs=[],
            run_status="revision_pendiente",
            event_message=f"Tramo {seg_idx} completado; corrida lista para revisión",
        )
        cleanup_video_cache(
            settings.worker_cache_dir,
            sha256=video.sha256,
            video_id=str(video.id),
        )
    else:
        queue.complete_job(
            job["id"],
            settings.worker_id,
            next_jobs=[],
            run_status="procesando",
            event_message=f"Tramo {seg_idx} completado ({remaining} pendiente(s))",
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
