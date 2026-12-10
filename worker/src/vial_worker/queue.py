from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

from vial_worker.storage import NonRecoverableStorageError


def _json_default(value: Any) -> Any:
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, datetime):
        return value.isoformat()
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def _opt_float(value: Any) -> float | None:
    return None if value is None else float(value)


@dataclass(frozen=True)
class VideoRecord:
    id: UUID
    org_id: UUID
    survey_id: UUID
    chapter_index: int
    time_offset_seconds: float
    storage_bucket: str
    storage_path: str
    original_filename: str
    sha256: str | None
    duration_seconds: float | None
    recorded_at: datetime | None = None
    rotation_degrees: int = 0
    is_vfr: bool = False
    codec: str | None = None
    fps: float | None = None
    has_embedded_gps: bool | None = None


@dataclass(frozen=True)
class SurveyRecord:
    id: UUID
    org_id: UUID
    km_from: float | None
    km_to: float | None
    direction: str
    gps_source: str
    external_gps_path: str | None
    gps_time_offset_seconds: float
    quality_config: dict[str, Any]
    route_id: UUID | None = None
    route_has_axis: bool = False
    off_route_threshold_m: float = 30.0
    route_code: str = ""
    route_name: str = ""


@dataclass(frozen=True)
class LrsProjection:
    chainage_km: float | None
    position_confidence: str
    axis_distance_m: float | None
    is_off_route: bool
    detected_direction: str | None
    axis_fraction: float | None


@dataclass(frozen=True)
class RunRecord:
    id: UUID
    org_id: UUID
    survey_id: UUID
    video_id: UUID
    model_name: str
    model_version: str
    license_status: str
    is_simulated: bool
    status: str
    frames_extracted: int
    quality_summary: dict[str, Any]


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
        *,
        settle_run: bool = False,
    ) -> dict[str, Any]:
        """Cierra el trabajo. Con settle_run=True la base decide el estado de la corrida
        (revision_pendiente si no queda otro trabajo, procesando si queda) con la corrida
        bloqueada; auditoría M-14."""
        payload_json = json.dumps(next_jobs or [], default=_json_default)
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select * from public.complete_job(%s::uuid, %s, %s::jsonb, %s, %s, %s)",
                    (str(job_id), worker_id, payload_json, run_status, event_message, settle_run),
                )
                row = cur.fetchone()
            conn.commit()
            if not row:
                raise RuntimeError(f"complete_job no devolvió fila para {job_id}")
            return row

    def mark_job_not_implemented(
        self,
        job_id: UUID | str,
        worker_id: str,
        message: str = "Paso no implementado todavía",
    ) -> dict[str, Any]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select * from public.mark_job_not_implemented(%s::uuid, %s, %s)",
                    (str(job_id), worker_id, message),
                )
                row = cur.fetchone()
            conn.commit()
            if not row:
                raise RuntimeError(f"mark_job_not_implemented no devolvió fila para {job_id}")
            return row

    def finish_detection_segment(self, job_id: UUID | str, worker_id: str) -> bool:
        """Marca el tramo como detectado y dice si este trabajo agrupa la corrida (M-14)."""
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select public.finish_detection_segment(%s::uuid, %s) as must_group",
                    (str(job_id), worker_id),
                )
                row = cur.fetchone()
            conn.commit()
        return bool(row and row["must_group"])

    def fail_job(
        self,
        job_id: UUID | str,
        worker_id: str,
        error_message: str,
        base_backoff_seconds: int = 30,
        non_recoverable: bool = False,
    ) -> dict[str, Any]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select * from public.fail_job(%s::uuid, %s, %s, %s, %s)",
                    (str(job_id), worker_id, error_message, base_backoff_seconds, non_recoverable),
                )
                row = cur.fetchone()
            conn.commit()
            if not row:
                raise RuntimeError(f"fail_job no devolvió fila para {job_id}")
            return row

    def _row_to_video(self, row: dict[str, Any]) -> VideoRecord:
        return VideoRecord(
            id=row["id"],
            org_id=row["org_id"],
            survey_id=row["survey_id"],
            chapter_index=int(row["chapter_index"]),
            time_offset_seconds=float(row["time_offset_seconds"] or 0.0),
            storage_bucket=row["storage_bucket"],
            storage_path=row["storage_path"],
            original_filename=row["original_filename"],
            sha256=row["sha256"],
            duration_seconds=row["duration_seconds"],
            recorded_at=row["recorded_at"],
            rotation_degrees=int(row["rotation_degrees"] or 0),
            is_vfr=bool(row["is_vfr"]),
            codec=row["codec"],
            fps=row["fps"],
            has_embedded_gps=row["has_embedded_gps"],
        )

    def get_video_record(self, video_id: UUID | str) -> VideoRecord:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select
                      id, org_id, survey_id, chapter_index,
                      time_offset_seconds::float, storage_bucket, storage_path,
                      original_filename, sha256, duration_seconds::float,
                      recorded_at, rotation_degrees, is_vfr, codec,
                      fps::float, has_embedded_gps
                    from public.survey_videos
                    where id = %s::uuid
                    """,
                    (str(video_id),),
                )
                row = cur.fetchone()
            if not row:
                raise RuntimeError(f"Video {video_id} no encontrado")
            return self._row_to_video(row)

    def list_survey_videos(self, survey_id: UUID | str) -> list[VideoRecord]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select
                      id, org_id, survey_id, chapter_index,
                      time_offset_seconds::float, storage_bucket, storage_path,
                      original_filename, sha256, duration_seconds::float,
                      recorded_at, rotation_degrees, is_vfr, codec,
                      fps::float, has_embedded_gps
                    from public.survey_videos
                    where survey_id = %s::uuid
                    order by chapter_index asc
                    """,
                    (str(survey_id),),
                )
                rows = cur.fetchall()
            return [self._row_to_video(row) for row in rows]

    def get_survey_record(self, survey_id: UUID | str) -> SurveyRecord:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select
                      s.id, s.org_id, s.km_from::float, s.km_to::float, s.direction,
                      s.gps_source, s.external_gps_path, s.gps_time_offset_seconds::float,
                      s.quality_config, s.route_id,
                      (r.axis_geom is not null) as route_has_axis,
                      coalesce(r.off_route_threshold_m, 30.0)::float as off_route_threshold_m,
                      coalesce(r.code, '') as route_code,
                      coalesce(r.name, '') as route_name
                    from public.surveys s
                    join public.routes r on r.id = s.route_id
                    where s.id = %s::uuid
                    """,
                    (str(survey_id),),
                )
                row = cur.fetchone()
            if not row:
                raise RuntimeError(f"Relevamiento {survey_id} no encontrado")
            return SurveyRecord(
                id=row["id"],
                org_id=row["org_id"],
                km_from=row["km_from"],
                km_to=row["km_to"],
                direction=row["direction"],
                gps_source=row["gps_source"],
                external_gps_path=row["external_gps_path"],
                gps_time_offset_seconds=float(row["gps_time_offset_seconds"] or 0.0),
                quality_config=dict(row["quality_config"] or {}),
                route_id=row["route_id"],
                route_has_axis=bool(row["route_has_axis"]),
                off_route_threshold_m=float(row["off_route_threshold_m"] or 30.0),
                route_code=str(row.get("route_code") or ""),
                route_name=str(row.get("route_name") or ""),
            )

    def project_point_on_route(
        self,
        route_id: UUID | str,
        *,
        lon: float,
        lat: float,
        heading_deg: float | None = None,
        max_distance_m: float | None = None,
    ) -> LrsProjection:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select
                      chainage_km::float as chainage_km,
                      position_confidence,
                      axis_distance_m::float as axis_distance_m,
                      is_off_route,
                      detected_direction,
                      axis_fraction
                    from public.project_point_on_route(%s::uuid, %s, %s, %s, %s)
                    """,
                    (str(route_id), lon, lat, heading_deg, max_distance_m),
                )
                row = cur.fetchone()
        if not row:
            return LrsProjection(
                chainage_km=None,
                position_confidence="none",
                axis_distance_m=None,
                is_off_route=False,
                detected_direction=None,
                axis_fraction=None,
            )
        return LrsProjection(
            chainage_km=row["chainage_km"],
            position_confidence=row["position_confidence"] or "none",
            axis_distance_m=row["axis_distance_m"],
            is_off_route=bool(row["is_off_route"]),
            detected_direction=row["detected_direction"],
            axis_fraction=row["axis_fraction"],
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

    def record_gps_sha256(self, survey_id: UUID | str, storage_path: str, sha256: str) -> str:
        """Auditoría B-03: registra el SHA-256 del GPX vinculado o verifica que coincida.

        Falla de forma no recuperable si el relevamiento ya no apunta a ese GPX o si el
        archivo descargado no es el registrado.
        """
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select external_gps_path, external_gps_sha256 from public.surveys "
                    "where id = %s::uuid for update",
                    (str(survey_id),),
                )
                row = cur.fetchone()
                if not row:
                    raise RuntimeError(f"Relevamiento {survey_id} no encontrado")
                if row["external_gps_path"] != storage_path:
                    raise NonRecoverableStorageError(
                        "El GPX vinculado al relevamiento cambió durante el procesamiento "
                        f"({row['external_gps_path']} ≠ {storage_path})."
                    )
                existing = row["external_gps_sha256"]
                if existing is None:
                    cur.execute(
                        "update public.surveys set external_gps_sha256 = %s where id = %s::uuid",
                        (sha256, str(survey_id)),
                    )
                    conn.commit()
                    return sha256
                if existing != sha256:
                    raise NonRecoverableStorageError(
                        f"El GPX descargado (SHA-256 {sha256}) no coincide con el registrado "
                        f"({existing})."
                    )
            conn.commit()
            return existing

    def update_video_probe_metadata(
        self,
        video_id: UUID | str,
        *,
        duration_seconds: float,
        width: int,
        height: int,
        fps: float,
        codec: str,
        has_embedded_gps: bool,
        recorded_at: datetime | None,
        rotation_degrees: int,
        is_vfr: bool,
        time_offset_seconds: float,
    ) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    update public.survey_videos
                    set
                      duration_seconds = %s,
                      width = %s,
                      height = %s,
                      fps = %s,
                      codec = %s,
                      has_embedded_gps = %s,
                      recorded_at = coalesce(%s, recorded_at),
                      rotation_degrees = %s,
                      is_vfr = %s,
                      time_offset_seconds = %s
                    where id = %s::uuid
                    """,
                    (
                        duration_seconds,
                        width,
                        height,
                        fps,
                        codec,
                        has_embedded_gps,
                        recorded_at,
                        rotation_degrees,
                        is_vfr,
                        time_offset_seconds,
                        str(video_id),
                    ),
                )
            conn.commit()

    def update_video_and_survey_track(
        self,
        video_id: UUID | str,
        survey_id: UUID | str,
        *,
        video_track_wkt: str | None,
        survey_track_wkt: str | None,
        gps_source: str,
    ) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                if video_track_wkt:
                    cur.execute(
                        """
                        update public.survey_videos
                        set track_geom = extensions.ST_GeomFromText(%s, 4326)
                        where id = %s::uuid
                        """,
                        (video_track_wkt, str(video_id)),
                    )
                if survey_track_wkt:
                    cur.execute(
                        """
                        update public.surveys
                        set
                          track_geom = extensions.ST_GeomFromText(%s, 4326),
                          gps_source = case
                            when gps_source = 'none' and %s <> 'none' then %s
                            else gps_source
                          end
                        where id = %s::uuid
                        """,
                        (survey_track_wkt, gps_source, gps_source, str(survey_id)),
                    )
            conn.commit()

    def insert_video_frames(self, frames: list[dict[str, Any]]) -> int:
        if not frames:
            return 0
        inserted = 0
        with self._connect() as conn:
            with conn.cursor() as cur:
                for f in frames:
                    cur.execute(
                        """
                        insert into public.video_frames (
                          org_id, survey_id, video_id, run_id,
                          frame_index, timestamp_ms, survey_timestamp_ms,
                          storage_path, sha256, width, height,
                          file_size_bytes, is_uploaded_evidence,
                          geom, speed_kmh, heading_deg, chainage_km,
                          chainage_is_estimated, position_confidence,
                          axis_distance_m, is_off_route, detected_direction,
                          blur_score, brightness_mean, captured_at
                        )
                        values (
                          %s::uuid, %s::uuid, %s::uuid, %s::uuid,
                          %s, %s, %s,
                          %s, %s, %s, %s,
                          %s, %s,
                          case
                            when %s::double precision is not null
                              and %s::double precision is not null
                              then extensions.ST_SetSRID(extensions.ST_MakePoint(%s, %s), 4326)
                            else null
                          end,
                          %s, %s, %s,
                          %s, %s,
                          %s, %s, %s,
                          %s, %s, %s
                        )
                        on conflict (run_id, frame_index) do nothing
                        """,
                        (
                            str(f["org_id"]),
                            str(f["survey_id"]),
                            str(f["video_id"]),
                            str(f["run_id"]),
                            int(f["frame_index"]),
                            int(f["timestamp_ms"]),
                            int(f["survey_timestamp_ms"]),
                            f["storage_path"],
                            f["sha256"],
                            f["width"],
                            f["height"],
                            f.get("file_size_bytes"),
                            bool(f.get("is_uploaded_evidence", False)),
                            f["lon"],
                            f["lat"],
                            f["lon"],
                            f["lat"],
                            f["speed_kmh"],
                            f["heading_deg"],
                            f["chainage_km"],
                            bool(f.get("chainage_is_estimated", True)),
                            f["position_confidence"],
                            f.get("axis_distance_m"),
                            bool(f.get("is_off_route", False)),
                            f.get("detected_direction"),
                            f["blur_score"],
                            f["brightness_mean"],
                            f["captured_at"],
                        ),
                    )
                    inserted += cur.rowcount
            conn.commit()
        return inserted

    def record_segment_quality_summary(
        self,
        run_id: UUID | str,
        segment_index: int,
        segment_stats: dict[str, Any],
        run_gps_meta: dict[str, Any],
    ) -> dict[str, Any]:
        """Consolida métricas por tramo en processing_runs de forma atómica e idempotente."""
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select quality_summary
                    from public.processing_runs
                    where id = %s::uuid
                    for update
                    """,
                    (str(run_id),),
                )
                row = cur.fetchone()
                if not row:
                    raise RuntimeError(f"Corrida {run_id} no encontrada")

                summary: dict[str, Any] = dict(row["quality_summary"] or {})
                segments: dict[str, Any] = dict(summary.get("segments") or {})
                segments[str(segment_index)] = segment_stats

                discarded_blur = sum(int(s.get("discarded_blur", 0)) for s in segments.values())
                discarded_exposure = sum(
                    int(s.get("discarded_exposure", 0)) for s in segments.values()
                )
                discarded_stopped = sum(
                    int(s.get("discarded_stopped", 0)) for s in segments.values()
                )
                off_route_frames = sum(
                    int(s.get("off_route_frames", 0)) for s in segments.values()
                )
                total_discarded = discarded_blur + discarded_exposure + discarded_stopped

                cur.execute(
                    """
                    select
                      count(*)::int as total,
                      coalesce(
                        sum(file_size_bytes) filter (where not is_uploaded_evidence), 0
                      )::bigint as local_bytes,
                      coalesce(
                        sum(file_size_bytes) filter (where is_uploaded_evidence), 0
                      )::bigint as uploaded_bytes
                    from public.video_frames
                    where run_id = %s::uuid
                    """,
                    (str(run_id),),
                )
                count_row = cur.fetchone()
                frames_extracted = int(count_row["total"]) if count_row else 0
                local_frames_bytes = int(count_row["local_bytes"]) if count_row else 0
                uploaded_evidence_bytes = int(count_row["uploaded_bytes"]) if count_row else 0

                updated_summary = {
                    **summary,
                    **run_gps_meta,
                    "frames_extracted": frames_extracted,
                    "frames_discarded": total_discarded,
                    "discarded_blur": discarded_blur,
                    "discarded_exposure": discarded_exposure,
                    "discarded_stopped": discarded_stopped,
                    "off_route_frames": off_route_frames,
                    "local_frames_bytes": local_frames_bytes,
                    "uploaded_evidence_bytes": uploaded_evidence_bytes,
                    "segments": segments,
                }

                cur.execute(
                    """
                    update public.processing_runs
                    set
                      frames_extracted = %s,
                      frames_discarded = %s,
                      quality_summary = %s::jsonb
                    where id = %s::uuid
                    """,
                    (
                        frames_extracted,
                        total_discarded,
                        json.dumps(updated_summary, default=_json_default),
                        str(run_id),
                    ),
                )
            conn.commit()
            return updated_summary

    def get_run_record(self, run_id: UUID | str) -> RunRecord:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select
                      id, org_id, survey_id, video_id, model_name, model_version,
                      license_status, is_simulated, status, frames_extracted, quality_summary
                    from public.processing_runs
                    where id = %s::uuid
                    """,
                    (str(run_id),),
                )
                row = cur.fetchone()
            if not row:
                raise RuntimeError(f"Corrida {run_id} no encontrada")
            return RunRecord(
                id=row["id"],
                org_id=row["org_id"],
                survey_id=row["survey_id"],
                video_id=row["video_id"],
                model_name=row["model_name"],
                model_version=row["model_version"],
                license_status=row["license_status"],
                is_simulated=bool(row["is_simulated"]),
                status=row["status"],
                frames_extracted=int(row["frames_extracted"] or 0),
                quality_summary=dict(row["quality_summary"] or {}),
            )

    def list_run_frames_for_segment(
        self,
        run_id: UUID | str,
        start_ms: int,
        end_ms: int | None,
    ) -> list[dict[str, Any]]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                if end_ms is None:
                    cur.execute(
                        """
                        select
                          id, org_id, survey_id, video_id, run_id, frame_index,
                          timestamp_ms, survey_timestamp_ms, storage_path, sha256,
                          width, height, chainage_km::float as chainage_km,
                          chainage_is_estimated, position_confidence,
                          axis_distance_m::float as axis_distance_m,
                          is_off_route, detected_direction,
                          blur_score::float as blur_score,
                          captured_at,
                          extensions.ST_Y(geom) as lat,
                          extensions.ST_X(geom) as lon
                        from public.video_frames
                        where run_id = %s::uuid
                          and timestamp_ms >= %s
                        order by timestamp_ms asc
                        """,
                        (str(run_id), start_ms),
                    )
                else:
                    cur.execute(
                        """
                        select
                          id, org_id, survey_id, video_id, run_id, frame_index,
                          timestamp_ms, survey_timestamp_ms, storage_path, sha256,
                          width, height, chainage_km::float as chainage_km,
                          chainage_is_estimated, position_confidence,
                          axis_distance_m::float as axis_distance_m,
                          is_off_route, detected_direction,
                          blur_score::float as blur_score,
                          captured_at,
                          extensions.ST_Y(geom) as lat,
                          extensions.ST_X(geom) as lon
                        from public.video_frames
                        where run_id = %s::uuid
                          and timestamp_ms >= %s
                          and timestamp_ms < %s
                        order by timestamp_ms asc
                        """,
                        (str(run_id), start_ms, end_ms),
                    )
                return list(cur.fetchall())

    def mark_frame_uploaded_evidence(self, frame_id: UUID | str) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    update public.video_frames
                    set is_uploaded_evidence = true
                    where id = %s::uuid
                    """,
                    (str(frame_id),),
                )
            conn.commit()

    def insert_observations(self, rows: list[dict[str, Any]]) -> int:
        if not rows:
            return 0
        inserted = 0
        with self._connect() as conn:
            with conn.cursor() as cur:
                for row in rows:
                    cur.execute(
                        """
                        insert into public.observations (
                          org_id, survey_id, video_id, run_id, frame_id,
                          detection_index, indicator_group, class_code,
                          proposed_severity, confidence, bbox, metrics,
                          geom, chainage_km, chainage_is_estimated,
                          position_confidence, axis_distance_m, is_off_route,
                          detected_direction, observed_at,
                          model_name, model_version,
                          chainage_start_km, chainage_end_km
                        )
                        values (
                          %s::uuid, %s::uuid, %s::uuid, %s::uuid, %s::uuid,
                          %s, %s, %s,
                          %s, %s, %s::jsonb, %s::jsonb,
                          case
                            when %s::double precision is not null
                              and %s::double precision is not null
                              then extensions.ST_SetSRID(extensions.ST_MakePoint(%s, %s), 4326)
                            else null
                          end,
                          %s, %s,
                          %s, %s, %s,
                          %s, %s,
                          %s, %s,
                          %s, %s
                        )
                        on conflict (run_id, frame_id, detection_index) do nothing
                        """,
                        (
                            str(row["org_id"]),
                            str(row["survey_id"]),
                            str(row["video_id"]),
                            str(row["run_id"]),
                            str(row["frame_id"]),
                            int(row["detection_index"]),
                            row["indicator_group"],
                            row["class_code"],
                            row["proposed_severity"],
                            float(row["confidence"]),
                            json.dumps(row["bbox"]),
                            json.dumps(row["metrics"], default=_json_default),
                            row["lon"],
                            row["lat"],
                            row["lon"],
                            row["lat"],
                            row["chainage_km"],
                            bool(row.get("chainage_is_estimated", True)),
                            row["position_confidence"],
                            row.get("axis_distance_m"),
                            bool(row.get("is_off_route", False)),
                            row.get("detected_direction"),
                            row["observed_at"],
                            row["model_name"],
                            row["model_version"],
                            row.get("chainage_start_km"),
                            row.get("chainage_end_km"),
                        ),
                    )
                    inserted += cur.rowcount
            conn.commit()
        return inserted

    def update_run_detection_metrics(
        self,
        run_id: UUID | str,
        *,
        segment_index: int,
        license_status: str,
        processing_ms_delta: int,
        detector_mode: str,
        detector_notice: str | None,
        confidence_threshold: float | None = None,
    ) -> int:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select quality_summary, frames_extracted
                    from public.processing_runs
                    where id = %s::uuid
                    for update
                    """,
                    (str(run_id),),
                )
                row = cur.fetchone()
                if not row:
                    raise RuntimeError(f"Corrida {run_id} no encontrada")

                summary: dict[str, Any] = dict(row["quality_summary"] or {})
                det_segments: dict[str, Any] = dict(summary.get("detection_segments") or {})
                det_segments[str(segment_index)] = int(processing_ms_delta)
                total_ms = sum(int(v) for v in det_segments.values())

                frames_extracted = int(row["frames_extracted"] or 0)
                avg_ms = (
                    round(total_ms / frames_extracted, 2) if frames_extracted > 0 else None
                )

                cur.execute(
                    """
                    select count(*)::int as obs_cnt
                    from public.observations
                    where run_id = %s::uuid
                    """,
                    (str(run_id),),
                )
                obs_cnt = int((cur.fetchone() or {}).get("obs_cnt") or 0)

                cur.execute(
                    """
                    select
                      coalesce(
                        sum(file_size_bytes) filter (where not is_uploaded_evidence), 0
                      )::bigint as local_bytes,
                      coalesce(
                        sum(file_size_bytes) filter (where is_uploaded_evidence), 0
                      )::bigint as uploaded_bytes
                    from public.video_frames
                    where run_id = %s::uuid
                    """,
                    (str(run_id),),
                )
                byte_row = cur.fetchone() or {}
                local_bytes = int(byte_row.get("local_bytes") or 0)
                uploaded_bytes = int(byte_row.get("uploaded_bytes") or 0)

                updated_summary = {
                    **summary,
                    "detection_segments": det_segments,
                    "detector_mode": detector_mode,
                    "detector_notice": detector_notice,
                    "confidence_threshold": (
                        round(float(confidence_threshold), 4)
                        if confidence_threshold is not None
                        else summary.get("confidence_threshold")
                    ),
                    "local_frames_bytes": local_bytes,
                    "uploaded_evidence_bytes": uploaded_bytes,
                }

                cur.execute(
                    """
                    update public.processing_runs
                    set
                      license_status = %s,
                      detections_count = %s,
                      processing_ms_total = %s,
                      avg_ms_per_frame = %s,
                      quality_summary = %s::jsonb
                    where id = %s::uuid
                    """,
                    (
                        license_status,
                        obs_cnt,
                        total_ms,
                        avg_ms,
                        json.dumps(updated_summary, default=_json_default),
                        str(run_id),
                    ),
                )
            conn.commit()
            return obs_cnt

    def is_run_cancelled(self, run_id: UUID | str) -> bool:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "select status from public.processing_runs where id = %s::uuid",
                    (str(run_id),),
                )
                row = cur.fetchone()
            return bool(row and row["status"] == "cancelado")

    def count_pending_jobs(
        self,
        run_id: UUID | str,
        exclude_job_id: UUID | str,
        *,
        exclude_job_types: list[str] | None = None,
    ) -> int:
        with self._connect() as conn:
            with conn.cursor() as cur:
                if exclude_job_types:
                    cur.execute(
                        """
                        select count(*)::int as pending
                        from public.processing_jobs
                        where run_id = %s::uuid
                          and id <> %s::uuid
                          and status in ('queued', 'running')
                          and not (job_type = any(%s))
                        """,
                        (str(run_id), str(exclude_job_id), exclude_job_types),
                    )
                else:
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

    def insert_frame_paint_metrics(self, rows: list[dict[str, Any]]) -> int:
        if not rows:
            return 0
        inserted = 0
        with self._connect() as conn:
            with conn.cursor() as cur:
                for row in rows:
                    cur.execute(
                        """
                        insert into public.frame_paint_metrics (
                          org_id, survey_id, video_id, run_id, frame_id,
                          mask_width, mask_height, mask_zlib, mask_sha256,
                          edge_line_continuity_pct, center_line_continuity_pct,
                          other_marking_continuity_pct, estimation_note,
                          is_simulated, model_name, model_version, license_status,
                          edge_left_pct, edge_right_pct
                        )
                        values (
                          %s::uuid, %s::uuid, %s::uuid, %s::uuid, %s::uuid,
                          %s, %s, %s, %s,
                          %s, %s,
                          %s, %s,
                          %s, %s, %s, %s,
                          %s, %s
                        )
                        on conflict (run_id, frame_id) do nothing
                        """,
                        (
                            str(row["org_id"]),
                            str(row["survey_id"]),
                            str(row["video_id"]),
                            str(row["run_id"]),
                            str(row["frame_id"]),
                            int(row["mask_width"]),
                            int(row["mask_height"]),
                            row["mask_zlib"],
                            row["mask_sha256"],
                            _opt_float(row.get("edge_line_continuity_pct")),
                            _opt_float(row.get("center_line_continuity_pct")),
                            float(row["other_marking_continuity_pct"]),
                            row["estimation_note"],
                            bool(row["is_simulated"]),
                            row["model_name"],
                            row["model_version"],
                            row["license_status"],
                            _opt_float(row.get("edge_left_pct")),
                            _opt_float(row.get("edge_right_pct")),
                        ),
                    )
                    inserted += cur.rowcount
            conn.commit()
        return inserted

    def list_run_paint_metrics_with_chainage(self, run_id: UUID | str) -> list[dict[str, Any]]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select
                      fpm.frame_id,
                      fpm.edge_line_continuity_pct::float as edge_line_continuity_pct,
                      fpm.center_line_continuity_pct::float as center_line_continuity_pct,
                      fpm.edge_left_pct::float as edge_left_pct,
                      fpm.edge_right_pct::float as edge_right_pct,
                      fpm.other_marking_continuity_pct::float as other_marking_continuity_pct,
                      fpm.is_simulated,
                      fpm.model_name,
                      fpm.model_version,
                      vf.chainage_km::float as chainage_km,
                      vf.is_off_route
                    from public.frame_paint_metrics fpm
                    join public.video_frames vf on vf.id = fpm.frame_id
                    where fpm.run_id = %s::uuid
                    order by vf.timestamp_ms asc
                    """,
                    (str(run_id),),
                )
                return list(cur.fetchall())

    def upsert_paint_segment_aggregates(self, rows: list[dict[str, Any]]) -> int:
        if not rows:
            return 0
        count = 0
        with self._connect() as conn:
            with conn.cursor() as cur:
                for row in rows:
                    cur.execute(
                        """
                        insert into public.paint_segment_aggregates (
                          org_id, survey_id, route_id, run_id, direction,
                          segment_km_start, segment_km_end, segment_length_m,
                          marking_type, avg_visible_continuity_pct, frames_count,
                          is_simulated, model_name, model_version
                        )
                        values (
                          %s::uuid, %s::uuid, %s::uuid, %s::uuid, %s,
                          %s, %s, %s,
                          %s, %s, %s,
                          %s, %s, %s
                        )
                        on conflict (run_id, segment_km_start, marking_type) do update
                        set
                          avg_visible_continuity_pct = excluded.avg_visible_continuity_pct,
                          frames_count = excluded.frames_count,
                          segment_km_end = excluded.segment_km_end,
                          segment_length_m = excluded.segment_length_m,
                          is_simulated = excluded.is_simulated,
                          model_name = excluded.model_name,
                          model_version = excluded.model_version
                        """,
                        (
                            str(row["org_id"]),
                            str(row["survey_id"]),
                            str(row["route_id"]),
                            str(row["run_id"]),
                            row["direction"],
                            float(row["segment_km_start"]),
                            float(row["segment_km_end"]),
                            int(row["segment_length_m"]),
                            row["marking_type"],
                            float(row["avg_visible_continuity_pct"]),
                            int(row["frames_count"]),
                            bool(row["is_simulated"]),
                            row["model_name"],
                            row["model_version"],
                        ),
                    )
                    count += 1
            conn.commit()
        return count

    def update_run_paint_summary(
        self,
        run_id: UUID | str,
        *,
        paint_model_name: str,
        paint_model_version: str,
        paint_is_simulated: bool,
        paint_segments_count: int,
        paint_notice: str | None,
    ) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select quality_summary
                    from public.processing_runs
                    where id = %s::uuid
                    for update
                    """,
                    (str(run_id),),
                )
                row = cur.fetchone()
                if not row:
                    return
                summary = dict(row["quality_summary"] or {})
                summary.update(
                    {
                        "paint_model_name": paint_model_name,
                        "paint_model_version": paint_model_version,
                        "paint_is_simulated": paint_is_simulated,
                        "paint_segments_count": paint_segments_count,
                        "paint_notice": paint_notice,
                    }
                )
                cur.execute(
                    """
                    update public.processing_runs
                    set quality_summary = %s::jsonb
                    where id = %s::uuid
                    """,
                    (json.dumps(summary, default=_json_default), str(run_id)),
                )
            conn.commit()

    def get_active_chainage_calibration(self, survey_id: UUID | str) -> dict[str, Any] | None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select
                      id, org_id, survey_id, video_id, version, direction, calibration_mode,
                      correction_factor::float as correction_factor,
                      gps_time_offset_seconds::float as gps_time_offset_seconds,
                      suggested_offset_seconds::float as suggested_offset_seconds,
                      sync_assumed_start,
                      factor_tolerance::float as factor_tolerance,
                      route_diff_threshold_m::float as route_diff_threshold_m,
                      warnings, route_comparison
                    from public.survey_chainage_calibrations
                    where survey_id = %s::uuid and is_active = true
                    limit 1
                    """,
                    (str(survey_id),),
                )
                cal = cur.fetchone()
                if not cal:
                    return None
                cur.execute(
                    """
                    select
                      id, slot, km::float as km, method,
                      video_time_seconds::float as video_time_seconds,
                      ahead_offset_meters::float as ahead_offset_meters,
                      extensions.ST_Y(geom) as lat,
                      extensions.ST_X(geom) as lon,
                      track_distance_m::float as track_distance_m,
                      snapshot_storage_path, snapshot_sha256
                    from public.survey_reference_milestones
                    where calibration_id = %s::uuid
                    order by slot asc
                    """,
                    (str(cal["id"]),),
                )
                milestones = list(cur.fetchall())
                cal["milestones"] = milestones
                return cal

    def update_calibration_analysis(
        self,
        calibration_id: UUID | str,
        *,
        correction_factor: float,
        sync_assumed_start: bool,
        suggested_offset_seconds: float | None,
        warnings: list[str],
        route_comparison: dict[str, Any] | None = None,
    ) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    update public.survey_chainage_calibrations
                    set
                      correction_factor = %s,
                      sync_assumed_start = %s,
                      suggested_offset_seconds = %s,
                      warnings = %s::jsonb,
                      route_comparison = %s::jsonb
                    where id = %s::uuid
                    """,
                    (
                        float(correction_factor),
                        bool(sync_assumed_start),
                        suggested_offset_seconds,
                        json.dumps(list(warnings), default=_json_default),
                        json.dumps(route_comparison, default=_json_default)
                        if route_comparison is not None
                        else None,
                        str(calibration_id),
                    ),
                )
            conn.commit()

    def list_frame_ids_by_index(
        self,
        run_id: UUID | str,
        frame_indices: list[int],
    ) -> dict[int, UUID]:
        if not frame_indices:
            return {}
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select id, frame_index
                    from public.video_frames
                    where run_id = %s::uuid
                      and frame_index = any(%s)
                    """,
                    (str(run_id), [int(i) for i in frame_indices]),
                )
                return {int(r["frame_index"]): r["id"] for r in cur.fetchall()}

    def list_run_frames_for_calibration(self, run_id: UUID | str) -> list[dict[str, Any]]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select
                      id, org_id, survey_id, video_id, run_id,
                      frame_index, timestamp_ms, survey_timestamp_ms,
                      captured_at, chainage_km::float as chainage_km,
                      position_confidence,
                      extensions.ST_Y(geom) as lat,
                      extensions.ST_X(geom) as lon
                    from public.video_frames
                    where run_id = %s::uuid
                    order by frame_index asc
                    """,
                    (str(run_id),),
                )
                return list(cur.fetchall())

    def insert_frame_chainage_versions(self, rows: list[dict[str, Any]]) -> int:
        if not rows:
            return 0
        inserted = 0
        with self._connect() as conn:
            with conn.cursor() as cur:
                for row in rows:
                    cur.execute(
                        """
                        insert into public.frame_chainage_versions (
                          org_id, calibration_id, frame_id,
                          chainage_km, position_confidence, is_extrapolated
                        )
                        values (%s::uuid, %s::uuid, %s::uuid, %s, %s, %s)
                        on conflict (calibration_id, frame_id) do nothing
                        """,
                        (
                            str(row["org_id"]),
                            str(row["calibration_id"]),
                            str(row["frame_id"]),
                            row["chainage_km"],
                            row["position_confidence"],
                            bool(row.get("is_extrapolated", False)),
                        ),
                    )
                    inserted += cur.rowcount
            conn.commit()
        return inserted

    def update_frame_chainages(self, rows: list[dict[str, Any]]) -> int:
        if not rows:
            return 0
        updated = 0
        with self._connect() as conn:
            with conn.cursor() as cur:
                for row in rows:
                    cur.execute(
                        """
                        update public.video_frames
                        set
                          chainage_km = %s,
                          position_confidence = %s
                        where id = %s::uuid
                        """,
                        (
                            row["chainage_km"],
                            row["position_confidence"],
                            str(row["frame_id"]),
                        ),
                    )
                    updated += cur.rowcount
            conn.commit()
        return updated

    def get_video_derivative(
        self, run_id: UUID | str, derivative_type: str
    ) -> dict[str, Any] | None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select id, storage_path, sha256
                    from public.video_derivatives
                    where run_id = %s::uuid and derivative_type = %s
                    """,
                    (str(run_id), derivative_type),
                )
                return cur.fetchone()

    def insert_frame_detections(self, rows: list[dict[str, Any]]) -> int:
        """Guarda las detecciones crudas de un tramo (idempotente al reintentar; B-06)."""
        if not rows:
            return 0
        inserted = 0
        with self._connect() as conn:
            with conn.cursor() as cur:
                for row in rows:
                    cur.execute(
                        """
                        insert into public.frame_detections (
                          org_id, run_id, frame_id, detection_index, rdd_code, class_code,
                          indicator_group, confidence, bbox_xyxy, proposed_severity,
                          model_name, model_version
                        )
                        values (
                          %s::uuid, %s::uuid, %s::uuid, %s, %s, %s,
                          %s, %s, %s, %s,
                          %s, %s
                        )
                        on conflict (run_id, frame_id, detection_index) do nothing
                        """,
                        (
                            str(row["org_id"]),
                            str(row["run_id"]),
                            str(row["frame_id"]),
                            int(row["detection_index"]),
                            row["rdd_code"],
                            row["class_code"],
                            row["indicator_group"],
                            float(row["confidence"]),
                            [int(v) for v in row["bbox_xyxy"]],
                            row.get("proposed_severity"),
                            row["model_name"],
                            row["model_version"],
                        ),
                    )
                    inserted += cur.rowcount
            conn.commit()
        return inserted

    def list_run_frames_with_detections(self, run_id: UUID | str) -> list[dict[str, Any]]:
        """Todos los fotogramas de la corrida con sus detecciones crudas, en orden (B-06)."""
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    select
                      vf.id, vf.frame_index, vf.timestamp_ms, vf.survey_timestamp_ms,
                      vf.storage_path, vf.sha256, vf.width, vf.height,
                      vf.chainage_km::float as chainage_km, vf.chainage_is_estimated,
                      vf.position_confidence, vf.axis_distance_m::float as axis_distance_m,
                      vf.is_off_route, vf.detected_direction,
                      vf.blur_score::float as blur_score, vf.captured_at,
                      extensions.ST_Y(vf.geom) as lat,
                      extensions.ST_X(vf.geom) as lon,
                      coalesce(
                        (
                          select jsonb_agg(
                            jsonb_build_object(
                              'detection_index', fd.detection_index,
                              'rdd_code', fd.rdd_code,
                              'class_code', fd.class_code,
                              'indicator_group', fd.indicator_group,
                              'confidence', fd.confidence::float,
                              'bbox_xyxy', to_jsonb(fd.bbox_xyxy),
                              'proposed_severity', fd.proposed_severity
                            )
                            order by fd.detection_index
                          )
                          from public.frame_detections fd
                          where fd.run_id = vf.run_id and fd.frame_id = vf.id
                        ),
                        '[]'::jsonb
                      ) as detections
                    from public.video_frames vf
                    where vf.run_id = %s::uuid
                    order by vf.timestamp_ms asc
                    """,
                    (str(run_id),),
                )
                return list(cur.fetchall())

    def insert_video_derivative(self, row: dict[str, Any]) -> UUID:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    insert into public.video_derivatives (
                      org_id, survey_id, run_id, source_video_id, source_sha256,
                      calibration_id, derivative_type, storage_bucket, storage_path,
                      sha256, file_size_bytes, width, height, duration_seconds,
                      crf, encoding_ms, metadata
                    )
                    values (
                      %s::uuid, %s::uuid, %s::uuid, %s::uuid, %s,
                      %s::uuid, %s, %s, %s,
                      %s, %s, %s, %s, %s,
                      %s, %s, %s::jsonb
                    )
                    on conflict (run_id, derivative_type) do nothing
                    returning id
                    """,
                    (
                        str(row["org_id"]),
                        str(row["survey_id"]),
                        str(row["run_id"]),
                        str(row["source_video_id"]),
                        row["source_sha256"],
                        str(row["calibration_id"]) if row.get("calibration_id") else None,
                        row.get("derivative_type", "labeled_1080p_h264"),
                        row.get("storage_bucket", "survey-derivatives"),
                        row["storage_path"],
                        row["sha256"],
                        int(row["file_size_bytes"]),
                        row.get("width"),
                        row.get("height"),
                        row.get("duration_seconds"),
                        row.get("crf"),
                        row.get("encoding_ms"),
                        json.dumps(row.get("metadata") or {}, default=_json_default),
                    ),
                )
                fetched = cur.fetchone()
                if fetched is None:
                    cur.execute(
                        """
                        select id from public.video_derivatives
                        where run_id = %s::uuid and derivative_type = %s
                        """,
                        (
                            str(row["run_id"]),
                            row.get("derivative_type", "labeled_1080p_h264"),
                        ),
                    )
                    fetched = cur.fetchone()
            conn.commit()
        assert fetched is not None
        return fetched["id"]
