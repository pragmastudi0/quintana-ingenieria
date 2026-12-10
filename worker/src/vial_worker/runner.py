from __future__ import annotations

import logging
import signal
import threading
from typing import Any

from vial_worker.config import WorkerSettings
from vial_worker.detector import InvalidModelMetadataError
from vial_worker.handlers import dispatch_job
from vial_worker.queue import QueueClient
from vial_worker.storage import (
    JobCancelledError,
    NonRecoverableStorageError,
    cleanup_video_cache,
)

logger = logging.getLogger(__name__)


def compute_db_retry_backoff_seconds(error_streak: int, max_seconds: int = 60) -> int:
    """Espera creciente ante caídas de PostgreSQL: 2s, 4s, 8s, 16s, 32s, 60s..."""
    if error_streak <= 0:
        return 0
    return int(min(max_seconds, 2**error_streak))


class WorkerRunner:
    """Ciclo principal del worker con renovación de arrendamiento y limpieza segura."""

    def __init__(self, settings: WorkerSettings, queue: QueueClient | None = None) -> None:
        self.settings = settings
        self.queue = queue or QueueClient(settings.database_url.get_secret_value())
        self._stop_event = threading.Event()
        self._db_error_streak = 0

    def stop(self) -> None:
        self._stop_event.set()

    def process_one(self, job_types: list[str] | None = None) -> bool:
        """Toma y procesa un trabajo disponible. Devuelve True si procesó uno."""
        job = self.queue.claim_next_job(
            self.settings.worker_id,
            lease_seconds=self.settings.lease_seconds,
            job_types=job_types,
        )
        if not job:
            return False

        self._execute_claimed_job(job)
        return True

    def _execute_claimed_job(self, job: dict[str, Any]) -> None:
        abort_event = threading.Event()
        stop_heartbeat = threading.Event()

        def heartbeat_loop() -> None:
            interval = max(1, self.settings.heartbeat_interval_seconds)
            while not stop_heartbeat.wait(interval):
                if self._stop_event.is_set():
                    abort_event.set()
                    return
                try:
                    alive = self.queue.renew_job_lease(
                        job["id"],
                        self.settings.worker_id,
                        lease_seconds=self.settings.lease_seconds,
                    )
                    if not alive:
                        logger.info("Arrendamiento perdido o corrida cancelada para %s", job["id"])
                        abort_event.set()
                        return
                except Exception:
                    logger.warning("Error transitorio renovando arrendamiento de %s", job["id"])

        hb_thread = threading.Thread(target=heartbeat_loop, daemon=True)
        hb_thread.start()

        def is_aborted() -> bool:
            return abort_event.is_set() or self._stop_event.is_set()

        try:
            dispatch_job(job, self.queue, self.settings, is_aborted)
        except JobCancelledError as exc:
            logger.info("Trabajo %s detenido: %s", job["id"], exc)
            self._cleanup_for_job(job, remove_local_frames=True)
        except (NonRecoverableStorageError, InvalidModelMetadataError) as exc:
            logger.error("Error no recuperable ejecutando %s: %s", job["id"], exc)
            try:
                self.queue.fail_job(
                    job["id"],
                    self.settings.worker_id,
                    str(exc),
                    base_backoff_seconds=0,
                    non_recoverable=True,
                )
            except Exception:
                logger.exception("Error registrando fallo no recuperable para %s", job["id"])
            self._cleanup_for_job(job, remove_local_frames=True)
        except Exception as exc:
            logger.exception("Fallo ejecutando trabajo %s", job["id"])
            try:
                updated = self.queue.fail_job(
                    job["id"],
                    self.settings.worker_id,
                    str(exc),
                    base_backoff_seconds=self.settings.backoff_base_seconds,
                )
                if updated.get("status") == "failed":
                    self._cleanup_for_job(job, remove_local_frames=False)
            except Exception:
                logger.exception("Error registrando fail_job para %s", job["id"])
        finally:
            stop_heartbeat.set()
            hb_thread.join(timeout=2.0)

    def _cleanup_for_job(
        self,
        job: dict[str, Any],
        *,
        remove_local_frames: bool = False,
    ) -> None:
        try:
            if self.queue.count_pending_jobs(job["run_id"], job["id"]) > 0:
                return
        except Exception:
            pass
        sha256: str | None = None
        try:
            video = self.queue.get_video_record(job["video_id"])
            sha256 = video.sha256
        except Exception:
            pass
        cleanup_video_cache(
            self.settings.worker_cache_dir,
            sha256=sha256,
            video_id=str(job["video_id"]),
            run_id=str(job["run_id"]),
            remove_local_frames=remove_local_frames,
        )

    def poll_cycle(self) -> float:
        """Ejecuta un ciclo de sondeo y devuelve segundos a esperar antes del siguiente."""
        try:
            processed = self.process_one()
        except Exception as exc:
            self._db_error_streak += 1
            backoff = compute_db_retry_backoff_seconds(self._db_error_streak)
            if self._db_error_streak <= 6 or self._db_error_streak % 5 == 0:
                logger.error(
                    "Error de conexión con la base (%s). Reintentando en %ds (intento #%d).",
                    exc,
                    backoff,
                    self._db_error_streak,
                )
            return float(backoff)

        if self._db_error_streak > 0:
            logger.info(
                "Conexión con la base restablecida tras %d error(es).",
                self._db_error_streak,
            )
            self._db_error_streak = 0

        return 0.0 if processed else float(max(1, self.settings.poll_interval_seconds))

    def run_forever(self) -> None:
        def _handle_signal(signum: int, _frame: Any) -> None:
            logger.info("Señal %s recibida; deteniendo worker...", signum)
            self.stop()

        signal.signal(signal.SIGTERM, _handle_signal)
        signal.signal(signal.SIGINT, _handle_signal)

        logger.info(
            "Worker %s iniciado (poll=%ss, lease=%ss)",
            self.settings.worker_id,
            self.settings.poll_interval_seconds,
            self.settings.lease_seconds,
        )

        while not self._stop_event.is_set():
            wait_seconds = self.poll_cycle()
            if wait_seconds > 0:
                self._stop_event.wait(wait_seconds)
