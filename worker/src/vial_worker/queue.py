from __future__ import annotations

import json
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from uuid import UUID

import psycopg
from psycopg.rows import dict_row


def _json_default(value: Any) -> Any:
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, UUID):
        return str(value)
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


@dataclass(frozen=True)
class VideoRecord:
    id: UUID
    org_id: UUID
    survey_id: UUID
    storage_bucket: str
    storage_path: str
    original_filename: str
    sha256: str | None
    duration_seconds: float | None


class QueueClient:
    """Acceso transaccional a la cola PostgreSQL y trazabilidad del worker."""

    def __init__(self, database_url: str) -> None:
        self._database_url = database_url

    def _connect(self) -> psycopg.Connection[dict[str, Any]]:
        return psycopg.connect(self._database_url, row_factory=dict_row)

    def claim_next_job(
        self,
        worker_id: str,
        lease_seconds: int = 60,
        job_types: list[str] | None = None,
    ) -> dict[str, Any] | None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select * from public.claim_next_job(%s, %s, %s)",
                    (worker_id, lease_seconds, job_types),
                )
                row = cur.fetchone()
            conn.commit()
            return row

    def renew_job_lease(
        self,
        job_id: UUID | str,
        worker_id: str,
        lease_seconds: int = 60,
        progress_pct: int | None = None,
    ) -> bool:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select public.renew_job_lease(%s::uuid, %s, %s, %s::smallint) as ok",
                    (str(job_id), worker_id, lease_seconds, progress_pct),
                )
                row = cur.fetchone()
            conn.commit()
            return bool(row and row["ok"])

    def complete_job(
        self,
        job_id: UUID | str,
        worker_id: str,
        next_jobs: list[dict[str, Any]] | None = None,
        run_status: str | None = None,
        event_message: str | None = None,
    ) -> dict[str, Any]:
        payload_json = json.dumps(next_jobs or [], default=_json_default)
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select * from public.complete_job(%s::uuid, %s, %s::jsonb, %s, %s)",
                    (str(job_id), worker_id, payload_json, run_status, event_message),
                )
                row = cur.fetchone()
            conn.commit()
            if not row:
                raise RuntimeError(f"complete_job no devolvió fila para {job_id}")
            return row

    def fail_job(
        self,
        job_id: UUID | str,
        worker_id: str,
        error_message: str,
        base_backoff_seconds: int = 30,
    ) -> dict[str, Any]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select * from public.fail_job(%s::uuid, %s, %s, %s)",
                    (str(job_id), worker_id, error_message, base_backoff_seconds),
                )
                row = cur.fetchone()
            conn.commit()
            if not row:
                raise RuntimeError(f"fail_job no devolvió fila para {job_id}")
            return row

    def get_video_record(self, video_id: UUID | str) -> VideoRecord:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select
                      id, org_id, survey_id, storage_bucket, storage_path,
                      original_filename, sha256, duration_seconds::float
                    from public.survey_videos
                    where id = %s::uuid
                    """,
                    (str(video_id),),
                )
                row = cur.fetchone()
            if not row:
                raise RuntimeError(f"Video {video_id} no encontrado")
            return VideoRecord(
                id=row["id"],
                org_id=row["org_id"],
                survey_id=row["survey_id"],
                storage_bucket=row["storage_bucket"],
                storage_path=row["storage_path"],
                original_filename=row["original_filename"],
                sha256=row["sha256"],
                duration_seconds=row["duration_seconds"],
            )

    def record_video_sha256(self, video_id: UUID | str, sha256: str) -> str:
        """Guarda el SHA-256 si aún es nulo; si ya existe y difiere, falla."""
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select sha256 from public.survey_videos where id = %s::uuid for update",
                    (str(video_id),),
                )
                row = cur.fetchone()
                if not row:
                    raise RuntimeError(f"Video {video_id} no encontrado")
                existing = row["sha256"]
                if existing is None:
                    cur.execute(
                        "update public.survey_videos set sha256 = %s where id = %s::uuid",
                        (sha256, str(video_id)),
                    )
                    conn.commit()
                    return sha256
                if existing != sha256:
                    raise ValueError(
                        f"El hash calculado ({sha256}) difiere del original inmutable ({existing})"
                    )
            conn.commit()
            return existing

    def is_run_cancelled(self, run_id: UUID | str) -> bool:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select status from public.processing_runs where id = %s::uuid",
                    (str(run_id),),
                )
                row = cur.fetchone()
            return bool(row and row["status"] == "cancelado")

    def count_pending_jobs(self, run_id: UUID | str, exclude_job_id: UUID | str) -> int:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select count(*)::int as pending
                    from public.processing_jobs
                    where run_id = %s::uuid
                      and id <> %s::uuid
                      and status in ('queued', 'running')
                    """,
                    (str(run_id), str(exclude_job_id)),
                )
                row = cur.fetchone()
            return int(row["pending"]) if row else 0

    def log_event(
        self,
        *,
        org_id: UUID | str,
        run_id: UUID | str,
        job_id: UUID | str | None,
        from_status: str | None,
        to_status: str,
        message: str,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    insert into public.processing_events
                      (org_id, run_id, job_id, from_status, to_status, message, metadata)
                    values (%s::uuid, %s::uuid, %s::uuid, %s, %s, %s, %s::jsonb)
                    """,
                    (
                        str(org_id),
                        str(run_id),
                        str(job_id) if job_id else None,
                        from_status,
                        to_status,
                        message,
                        json.dumps(metadata or {}),
                    ),
                )
            conn.commit()
