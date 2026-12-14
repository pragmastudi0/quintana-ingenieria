from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import onnx
import psycopg
import pytest
from onnx import TensorProto, helper
from psycopg.rows import dict_row

from vial_worker.config import WorkerSettings
from vial_worker.detector import DetectorUnavailableError
from vial_worker.handlers import handle_detect_defects, handle_extract_frames
from vial_worker.queue import QueueClient
from vial_worker.runner import WorkerRunner

DATABASE_URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(
    not DATABASE_URL,
    reason="DATABASE_URL no definida; saltando tests de integración contra PostgreSQL",
)


@dataclass
class FixtureIds:
    org_id: uuid.UUID
    user_id: uuid.UUID
    route_id: uuid.UUID
    survey_id: uuid.UUID
    video_id: uuid.UUID


def _create_fixture(db_url: str, duration_seconds: float = 250.0) -> FixtureIds:
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    route_id = uuid.uuid4()
    survey_id = uuid.uuid4()
    video_id = uuid.uuid4()
    slug = f"int-{org_id.hex[:10]}"

    with psycopg.connect(db_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                insert into auth.users (
                  id, instance_id, aud, role, email, encrypted_password,
                  email_confirmed_at, created_at, updated_at,
                  confirmation_token, recovery_token, email_change_token_new, email_change
                ) values (
                  %s, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                  %s, 'hash', now(), now(), now(), '', '', '', ''
                )
                """,
                (user_id, f"{slug}@test.local"),
            )
            cur.execute(
                "insert into public.organizations (id, name, slug) values (%s, %s, %s)",
                (org_id, f"Org {slug}", slug),
            )
            cur.execute(
                """
                insert into public.organization_members (org_id, user_id, role)
                values (%s, %s, 'admin')
                """,
                (org_id, user_id),
            )
            cur.execute(
                """
                insert into public.routes (id, org_id, code, name)
                values (%s, %s, %s, 'Ruta Test')
                """,
                (route_id, org_id, f"R-{org_id.hex[:6]}"),
            )
            cur.execute(
                """
                insert into public.surveys (
                  id, org_id, route_id, direction, survey_date, created_by
                )
                values (%s, %s, %s, 'ascendente', '2026-12-08', %s)
                """,
                (survey_id, org_id, route_id, user_id),
            )
            cur.execute(
                """
                insert into public.survey_videos (
                  id, org_id, survey_id, chapter_index, storage_path,
                  original_filename, file_size_bytes, duration_seconds,
                  upload_status, uploaded_by
                ) values (%s, %s, %s, 1, %s, 'test.mp4', 4096, %s, 'uploaded', %s)
                """,
                (
                    video_id,
                    org_id,
                    survey_id,
                    f"{org_id}/{survey_id}/{video_id}/test.mp4",
                    duration_seconds,
                    user_id,
                ),
            )
        conn.commit()
    return FixtureIds(org_id, user_id, route_id, survey_id, video_id)


def _cleanup_fixture(db_url: str, fx: FixtureIds) -> None:
    with psycopg.connect(db_url) as conn:
        with conn.cursor() as cur:
            # Deshabilitamos triggers de inmutabilidad solo durante teardown de test
            cur.execute(
                "alter table public.observation_validations "
                "disable trigger trg_observation_validations_immutable"
            )
            cur.execute(
                "alter table public.observations "
                "disable trigger trg_observations_immutable"
            )
            cur.execute(
                "alter table public.processing_events "
                "disable trigger trg_processing_events_immutable"
            )
            cur.execute(
                "alter table public.survey_videos "
                "disable trigger trg_survey_videos_immutable"
            )
            # Auditoría B-13: video_frames también es de solo inserción.
            cur.execute(
                "alter table public.video_frames "
                "disable trigger trg_video_frames_immutable"
            )
            cur.execute(
                "delete from public.observation_validations where org_id = %s",
                (fx.org_id,),
            )
            cur.execute("delete from public.observations where org_id = %s", (fx.org_id,))
            cur.execute("delete from public.video_frames where org_id = %s", (fx.org_id,))
            cur.execute("delete from public.processing_events where org_id = %s", (fx.org_id,))
            cur.execute("delete from public.processing_jobs where org_id = %s", (fx.org_id,))
            cur.execute("delete from public.processing_runs where org_id = %s", (fx.org_id,))
            cur.execute("delete from public.survey_videos where org_id = %s", (fx.org_id,))
            cur.execute("delete from public.surveys where org_id = %s", (fx.org_id,))
            cur.execute("delete from public.routes where org_id = %s", (fx.org_id,))
            cur.execute("delete from public.organizations where id = %s", (fx.org_id,))
            cur.execute("delete from auth.users where id = %s", (fx.user_id,))
            cur.execute(
                "alter table public.processing_events "
                "enable trigger trg_processing_events_immutable"
            )
            cur.execute(
                "alter table public.survey_videos "
                "enable trigger trg_survey_videos_immutable"
            )
            cur.execute(
                "alter table public.video_frames "
                "enable trigger trg_video_frames_immutable"
            )
            cur.execute(
                "alter table public.observations "
                "enable trigger trg_observations_immutable"
            )
            cur.execute(
                "alter table public.observation_validations "
                "enable trigger trg_observation_validations_immutable"
            )
        conn.commit()


def _enqueue_as_user(
    db_url: str,
    fx: FixtureIds,
    model_version: str = "0.1.0",
    *,
    model_name: str = "mock",
) -> uuid.UUID:
    with psycopg.connect(db_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "select * from public.reprocess_survey_video(%s, %s, %s, '1.0')",
                (fx.video_id, model_name, model_version),
            )
            row = cur.fetchone()
        conn.commit()
    assert row is not None
    return row["id"]


def test_a_two_parallel_workers_never_claim_same_job() -> None:
    assert DATABASE_URL is not None
    fx = _create_fixture(DATABASE_URL)
    try:
        run_id = _enqueue_as_user(DATABASE_URL, fx)

        def try_claim(worker_id: str) -> dict | None:
            client = QueueClient(DATABASE_URL)
            # Filtramos por run_id inspeccionando el claim global en cola limpia o filtrando
            return client.claim_next_job(worker_id, lease_seconds=60)

        with ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(try_claim, "parallel-w1")
            f2 = pool.submit(try_claim, "parallel-w2")
            r1 = f1.result()
            r2 = f2.result()

        claimed = [r for r in (r1, r2) if r is not None]
        assert len(claimed) == 1
        assert claimed[0]["run_id"] == run_id
    finally:
        _cleanup_fixture(DATABASE_URL, fx)


def test_b_lease_expiry_allows_takeover_and_rejects_late_completion() -> None:
    assert DATABASE_URL is not None
    fx = _create_fixture(DATABASE_URL)
    try:
        run_id = _enqueue_as_user(DATABASE_URL, fx)
        q1 = QueueClient(DATABASE_URL)
        q2 = QueueClient(DATABASE_URL)

        # Worker 1 toma el trabajo con lease de 1s y "muere"
        job1 = q1.claim_next_job("dead-worker", lease_seconds=1)
        assert job1 is not None
        assert job1["attempts"] == 1

        time.sleep(1.3)

        # Worker 2 retoma el mismo trabajo tras vencer el lease
        job2 = q2.claim_next_job("alive-worker", lease_seconds=60)
        assert job2 is not None
        assert job2["id"] == job1["id"]
        assert job2["attempts"] == 2
        assert job2["locked_by"] == "alive-worker"

        # Worker 2 completa y encola tramos de manera idempotente (si lo llama dos veces no duplica)
        next_jobs = [
            {
                "job_type": "extract_frames",
                "segment_index": 0,
                "segment_start_seconds": 0,
                "segment_end_seconds": 120,
                "idempotency_key": f"{run_id}:extract_frames:0",
            },
            {
                "job_type": "extract_frames",
                "segment_index": 1,
                "segment_start_seconds": 120,
                "segment_end_seconds": 250,
                "idempotency_key": f"{run_id}:extract_frames:1",
            },
        ]
        q2.complete_job(job2["id"], "alive-worker", next_jobs=next_jobs, run_status="procesando")

        # Worker 1 revive e intenta completar tarde -> debe ser rechazado
        with pytest.raises(psycopg.errors.RaiseException):
            q1.complete_job(job1["id"], "dead-worker", next_jobs=next_jobs, run_status="procesando")

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            jobs = conn.execute(
                """
                select job_type, segment_index, status
                from public.processing_jobs
                where run_id = %s
                order by created_at, segment_index
                """,
                (run_id,),
            ).fetchall()
        assert len(jobs) == 3  # 1 validate_video + 2 extract_frames, cero duplicados
    finally:
        _cleanup_fixture(DATABASE_URL, fx)


def test_c_three_failures_move_run_to_error_recuperable_with_reason() -> None:
    assert DATABASE_URL is not None
    fx = _create_fixture(DATABASE_URL)
    try:
        run_id = _enqueue_as_user(DATABASE_URL, fx)
        q = QueueClient(DATABASE_URL)

        for idx in range(1, 4):
            job = q.claim_next_job("fail-worker", lease_seconds=30)
            assert job is not None
            updated = q.fail_job(
                job["id"],
                "fail-worker",
                f"Fallo simulado intento {idx}",
                base_backoff_seconds=0,
            )

        assert updated["status"] == "failed"
        assert updated["error_message"] == "Fallo simulado intento 3"

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            run = conn.execute(
                "select status from public.processing_runs where id = %s",
                (run_id,),
            ).fetchone()
        assert run is not None
        assert run["status"] == "error_recuperable"
    finally:
        _cleanup_fixture(DATABASE_URL, fx)


def test_d_cancel_running_job_aborts_worker_and_logs_event() -> None:
    assert DATABASE_URL is not None
    fx = _create_fixture(DATABASE_URL)
    try:
        run_id = _enqueue_as_user(DATABASE_URL, fx)
        q = QueueClient(DATABASE_URL)
        job = q.claim_next_job("cancel-worker", lease_seconds=60)
        assert job is not None

        with psycopg.connect(DATABASE_URL) as conn:
            conn.execute(
                "select public.cancel_processing_run(%s, 'Cancelación desde prueba')",
                (run_id,),
            )
            conn.commit()

        # El heartbeat detecta inmediatamente la cancelación
        assert q.renew_job_lease(job["id"], "cancel-worker", lease_seconds=60) is False

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            run = conn.execute(
                "select status from public.processing_runs where id = %s",
                (run_id,),
            ).fetchone()
            jrow = conn.execute(
                "select status from public.processing_jobs where id = %s",
                (job["id"],),
            ).fetchone()
            events = conn.execute(
                """
                select to_status, message
                from public.processing_events
                where run_id = %s and to_status = 'cancelado'
                """,
                (run_id,),
            ).fetchall()

        assert run["status"] == "cancelado"
        assert jrow["status"] == "cancelled"
        assert len(events) == 1
        assert events[0]["message"] == "Cancelación desde prueba"
    finally:
        _cleanup_fixture(DATABASE_URL, fx)


def test_e_manual_retry_of_error_recuperable_preserves_completed_segments() -> None:
    assert DATABASE_URL is not None
    fx = _create_fixture(DATABASE_URL)
    try:
        run_id = _enqueue_as_user(DATABASE_URL, fx)
        q = QueueClient(DATABASE_URL)

        # Completa validate_video generando 2 tramos
        root = q.claim_next_job("w-retry", lease_seconds=60)
        assert root is not None
        q.complete_job(
            root["id"],
            "w-retry",
            next_jobs=[
                {
                    "job_type": "extract_frames",
                    "segment_index": 0,
                    "idempotency_key": f"{run_id}:extract_frames:0",
                },
                {
                    "job_type": "extract_frames",
                    "segment_index": 1,
                    "idempotency_key": f"{run_id}:extract_frames:1",
                },
            ],
            run_status="procesando",
        )

        # Tramo 0 se completa
        seg0 = q.claim_next_job("w-retry", lease_seconds=60)
        assert seg0 is not None and seg0["segment_index"] == 0
        q.complete_job(seg0["id"], "w-retry", next_jobs=[], run_status="procesando")

        # Tramo 1 falla 3 veces -> error_recuperable
        for _ in range(3):
            seg1 = q.claim_next_job("w-retry", lease_seconds=60)
            assert seg1 is not None and seg1["segment_index"] == 1
            q.fail_job(seg1["id"], "w-retry", "Error tramo 1", base_backoff_seconds=0)

        # Reintento manual
        with psycopg.connect(DATABASE_URL) as conn:
            conn.execute("select public.retry_processing_run(%s)", (run_id,))
            conn.commit()

        # Solo el tramo 1 vuelve a ejecutarse; tramo 0 sigue completed y no se duplica
        reclaimed = q.claim_next_job("w-retry", lease_seconds=60)
        assert reclaimed is not None
        assert reclaimed["id"] == seg1["id"]
        assert reclaimed["segment_index"] == 1

        q.complete_job(reclaimed["id"], "w-retry", next_jobs=[], run_status="revision_pendiente")

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            jobs = conn.execute(
                "select status from public.processing_jobs where run_id = %s",
                (run_id,),
            ).fetchall()
        assert len(jobs) == 3
        assert all(j["status"] == "completed" for j in jobs)
    finally:
        _cleanup_fixture(DATABASE_URL, fx)


def test_f_reprocess_with_new_model_creates_new_run_and_keeps_previous(tmp_path) -> None:
    assert DATABASE_URL is not None
    fx = _create_fixture(DATABASE_URL)
    try:
        run_v1 = _enqueue_as_user(DATABASE_URL, fx, model_version="0.1.0")
        run_v2 = _enqueue_as_user(DATABASE_URL, fx, model_version="0.2.0")
        assert run_v1 != run_v2

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            runs = conn.execute(
                """
                select id, model_version, status
                from public.processing_runs
                where video_id = %s
                order by created_at
                """,
                (fx.video_id,),
            ).fetchall()
        assert len(runs) == 2
        assert [r["model_version"] for r in runs] == ["0.1.0", "0.2.0"]

        # Runner inicializado sin errores con settings reales
        settings = WorkerSettings(
            _env_file=None,
            supabase_url="http://127.0.0.1:54521",
            supabase_service_role_key="dummy-service-key",
            database_url=DATABASE_URL,
            worker_cache_dir=str(tmp_path),
        )
        runner = WorkerRunner(settings)
        assert runner.settings.worker_id == "local-cpu-1"
    finally:
        _cleanup_fixture(DATABASE_URL, fx)


def test_segment_decimal_roundtrip_with_handlers(tmp_path: Path, monkeypatch) -> None:
    """Verifica extracción a caché local, detección agrupada, subida selectiva e idempotencia."""
    assert DATABASE_URL is not None
    if not shutil.which("ffmpeg"):
        pytest.skip("ffmpeg no disponible")

    fx = _create_fixture(DATABASE_URL, duration_seconds=10.0)
    try:
        pts_xml = []
        for s in range(0, 11):
            lat = -31.420000 + s * 0.00015
            pts_xml.append(
                f'<trkpt lat="{lat:.6f}" lon="-64.188000">'
                f"<time>2026-12-09T12:00:{s:02d}Z</time></trkpt>"
            )
        gpx_bytes = (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>'
            + "".join(pts_xml).encode("utf-8")
            + b"</trkseg></trk></gpx>"
        )
        with psycopg.connect(DATABASE_URL) as conn:
            conn.execute(
                """
                update public.surveys
                set km_from = 10.000, km_to = 10.500, gps_source = 'gpx',
                    external_gps_path = %s
                where id = %s
                """,
                (f"{fx.org_id}/{fx.survey_id}/ruta.gpx", fx.survey_id),
            )
            conn.commit()

        raw_video = tmp_path / "src.mp4"
        proc = subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-v",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x240:rate=10:duration=10",
                "-c:v",
                "libx264",
                "-movflags",
                "use_metadata_tags",
                "-metadata",
                "com.apple.quicktime.creationdate=2026-12-09T09:00:00-0300",
                str(raw_video),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, proc.stderr

        real_sha = hashlib.sha256(raw_video.read_bytes()).hexdigest()
        cached_file = tmp_path / f"{fx.video_id}-{real_sha}.video"
        raw_video.replace(cached_file)

        q = QueueClient(DATABASE_URL)
        q.record_video_sha256(fx.video_id, real_sha)
        q.update_video_probe_metadata(
            fx.video_id,
            duration_seconds=10.0,
            width=320,
            height=240,
            fps=10.0,
            codec="h264",
            has_embedded_gps=False,
            recorded_at=datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC),
            rotation_degrees=0,
            is_vfr=False,
            time_offset_seconds=0.0,
        )

        uploaded_evidence: list[str] = []
        monkeypatch.setattr(
            "vial_worker.handlers.download_and_cache_gps",
            lambda **kwargs: (gpx_bytes, False),
        )
        monkeypatch.setattr(
            "vial_worker.handlers.upload_evidence_frame",
            lambda **kwargs: (
                uploaded_evidence.append(kwargs["storage_path"]) or kwargs["storage_path"]
            ),
        )

        run_id = _enqueue_as_user(DATABASE_URL, fx, model_version="0.3.0")

        root = q.claim_next_job("w-dec", lease_seconds=60)
        assert root is not None
        q.complete_job(
            root["id"],
            "w-dec",
            next_jobs=[
                {
                    "job_type": "extract_frames",
                    "segment_index": 0,
                    "segment_start_seconds": 0.0,
                    "segment_end_seconds": 10.0,
                    "idempotency_key": f"{run_id}:extract_frames:0",
                },
            ],
            run_status="archivo_validado",
        )

        settings = WorkerSettings(
            _env_file=None,
            supabase_url="http://127.0.0.1:54521",
            supabase_service_role_key="dummy-key",
            database_url=DATABASE_URL,
            worker_id="w-dec",
            worker_cache_dir=str(tmp_path),
            min_blur_variance=10.0,
        )

        job_extract = q.claim_next_job("w-dec", lease_seconds=60, job_types=["extract_frames"])
        assert job_extract is not None
        handle_extract_frames(job_extract, q, settings, lambda: False)

        local_jpegs = sorted((tmp_path / "frames" / str(run_id)).glob("frame_*.jpg"))
        assert len(local_jpegs) >= 20
        assert len(uploaded_evidence) == 0

        job_detect = q.claim_next_job("w-dec", lease_seconds=60, job_types=["detect_defects"])
        assert job_detect is not None
        handle_detect_defects(job_detect, q, settings, lambda: False)

        assert not cached_file.exists()
        assert not (tmp_path / "frames" / str(run_id)).exists()
        assert 1 <= len(uploaded_evidence) < len(local_jpegs)

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            run = conn.execute(
                """
                select status, frames_extracted, detections_count, is_simulated, quality_summary
                from public.processing_runs
                where id = %s
                """,
                (run_id,),
            ).fetchone()
            obs_before = conn.execute(
                """
                select frame_id, class_code, confidence, bbox, chainage_is_estimated,
                       position_confidence, model_name, extensions.ST_SRID(geom) as srid
                from public.observations
                where run_id = %s
                """,
                (run_id,),
            ).fetchall()
            evidence_cnt = conn.execute(
                """
                select count(*)::int as cnt
                from public.video_frames
                where run_id = %s and is_uploaded_evidence
                """,
                (run_id,),
            ).fetchone()["cnt"]

        assert run is not None
        assert run["status"] == "revision_pendiente"
        assert run["is_simulated"] is True
        assert run["detections_count"] == len(obs_before) >= 2
        assert evidence_cnt == len(uploaded_evidence)
        assert all(o["chainage_is_estimated"] is True for o in obs_before)
        assert all(o["position_confidence"] in ("B", "C") for o in obs_before)
        assert all(o["model_name"] == "mock" for o in obs_before)
        assert all(o["srid"] == 4326 for o in obs_before)

        dup_inserted = q.insert_observations(
            [
                {
                    "org_id": fx.org_id,
                    "survey_id": fx.survey_id,
                    "video_id": fx.video_id,
                    "run_id": run_id,
                    "frame_id": obs_before[0]["frame_id"],
                    "detection_index": 0,
                    "indicator_group": "fisuras",
                    "class_code": "fisura_longitudinal",
                    "proposed_severity": "media",
                    "confidence": 0.8,
                    "bbox": obs_before[0]["bbox"],
                    "metrics": {},
                    "lon": -64.188,
                    "lat": -31.42,
                    "chainage_km": 10.0,
                    "position_confidence": "B",
                    "observed_at": datetime.now(UTC),
                    "model_name": "mock",
                    "model_version": "0.3.0",
                }
            ]
        )
        assert dup_inserted == 0
    finally:
        _cleanup_fixture(DATABASE_URL, fx)


def test_non_recoverable_error_stops_on_first_attempt() -> None:
    assert DATABASE_URL is not None
    fx = _create_fixture(DATABASE_URL)
    try:
        run_id = _enqueue_as_user(DATABASE_URL, fx, model_version="0.4.0")
        q = QueueClient(DATABASE_URL)

        job = q.claim_next_job("w-404", lease_seconds=60)
        assert job is not None
        failed = q.fail_job(
            job["id"],
            "w-404",
            "Archivo inexistente en Storage: HTTP 404",
            base_backoff_seconds=0,
            non_recoverable=True,
        )
        assert failed["status"] == "failed"
        assert q.claim_next_job("w-other", lease_seconds=60) is None

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            run = conn.execute(
                "select status from public.processing_runs where id = %s",
                (run_id,),
            ).fetchone()
        assert run is not None and run["status"] == "error_no_recuperable"
    finally:
        _cleanup_fixture(DATABASE_URL, fx)


def test_detect_defects_persists_onnx_threshold_and_fails_without_model(
    tmp_path: Path, monkeypatch
) -> None:
    """Con ONNX presente guarda modelo/umbral/internal_review; sin modelo cae a mock."""
    assert DATABASE_URL is not None
    if not shutil.which("ffmpeg"):
        pytest.skip("ffmpeg no disponible")

    onnx_path = tmp_path / "rfdetr_test.onnx"
    meta_path = tmp_path / "rfdetr_test.json"

    dets_tensor = helper.make_tensor(
        "const_dets",
        TensorProto.FLOAT,
        [1, 1, 4],
        [0.30, 0.70, 0.30, 0.25],
    )
    labels_tensor = helper.make_tensor(
        "const_labels",
        TensorProto.FLOAT,
        [1, 1, 5],
        [2.2, -5.0, -5.0, -5.0, -5.0],  # sigmoid(2.2) ≈ 0.90 -> D00
    )
    graph = helper.make_graph(
        [
            helper.make_node("Constant", inputs=[], outputs=["dets"], value=dets_tensor),
            helper.make_node("Constant", inputs=[], outputs=["labels"], value=labels_tensor),
        ],
        "TinyRfDetrQueue",
        [helper.make_tensor_value_info("images", TensorProto.FLOAT, [1, 3, 64, 64])],
        [
            helper.make_tensor_value_info("dets", TensorProto.FLOAT, [1, 1, 4]),
            helper.make_tensor_value_info("labels", TensorProto.FLOAT, [1, 1, 5]),
        ],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    onnx.save(model, str(onnx_path))

    meta_path.write_text(
        json.dumps(
            {
                "model_name": "rfdetr-small-rdd2022",
                "model_version": "0.1.0-rdd2022",
                "license": "CC BY-SA 4.0 – RDD2022 – internal_review",
                "license_status": "internal_review",
                "classes": ["D00", "D10", "D20", "D40"],
                "confidence_threshold": 0.35,
                "input_size": [64, 64],
                "output_format": "rfdetr",
                "normalization": "imagenet",
                "class_index_offset": 0,
            }
        ),
        encoding="utf-8",
    )

    fx = _create_fixture(DATABASE_URL, duration_seconds=6.0)
    try:
        raw_video = tmp_path / "src_onnx.mp4"
        proc = subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-v",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x120:rate=10:duration=6",
                "-c:v",
                "libx264",
                str(raw_video),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, proc.stderr
        real_sha = hashlib.sha256(raw_video.read_bytes()).hexdigest()
        backup_video = tmp_path / "backup_src.mp4"
        shutil.copy2(raw_video, backup_video)
        raw_video.replace(tmp_path / f"{fx.video_id}-{real_sha}.video")

        q = QueueClient(DATABASE_URL)
        q.record_video_sha256(fx.video_id, real_sha)
        q.update_video_probe_metadata(
            fx.video_id,
            duration_seconds=6.0,
            width=160,
            height=120,
            fps=10.0,
            codec="h264",
            has_embedded_gps=False,
            recorded_at=datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC),
            rotation_degrees=0,
            is_vfr=False,
            time_offset_seconds=0.0,
        )
        monkeypatch.setattr(
            "vial_worker.handlers.upload_evidence_frame",
            lambda **kwargs: kwargs["storage_path"],
        )

        # 1) Corrida con ONNX presente y umbral 0.25
        run_real = _enqueue_as_user(
            DATABASE_URL,
            fx,
            model_name="rfdetr-small-rdd2022",
            model_version="0.1.0-rdd2022",
        )
        root_1 = q.claim_next_job("w-real", lease_seconds=60)
        assert root_1 is not None
        q.complete_job(
            root_1["id"],
            "w-real",
            next_jobs=[
                {
                    "job_type": "extract_frames",
                    "segment_index": 0,
                    "segment_start_seconds": 0.0,
                    "segment_end_seconds": 6.0,
                    "idempotency_key": f"{run_real}:extract_frames:0",
                }
            ],
            run_status="archivo_validado",
        )

        settings_real = WorkerSettings(
            _env_file=None,
            supabase_url="http://127.0.0.1:54521",
            supabase_service_role_key="dummy-key",
            database_url=DATABASE_URL,
            worker_id="w-real",
            worker_cache_dir=str(tmp_path),
            min_blur_variance=0.0,
            min_brightness_mean=0.0,
            max_brightness_mean=255.0,
            max_overexposed_ratio=1.0,
            visual_stopped_mad_threshold=0.0,
            model_path=str(onnx_path),
            model_metadata_path=str(meta_path),
            model_confidence_threshold=0.25,
        )
        j_ext_1 = q.claim_next_job("w-real", lease_seconds=60, job_types=["extract_frames"])
        assert j_ext_1 is not None
        handle_extract_frames(j_ext_1, q, settings_real, lambda: False)
        j_det_1 = q.claim_next_job("w-real", lease_seconds=60, job_types=["detect_defects"])
        assert j_det_1 is not None
        handle_detect_defects(j_det_1, q, settings_real, lambda: False)

        # 2) Corrida pidiendo modelo real pero sin .onnx -> error, sin caer al simulado
        #    (auditoría M-13, decisión del usuario 2026-12-10: siempre real).
        shutil.copy2(backup_video, tmp_path / f"{fx.video_id}-{real_sha}.video")
        run_fb = _enqueue_as_user(
            DATABASE_URL,
            fx,
            model_name="rfdetr-small-rdd2022",
            model_version="0.1.0-fallback",
        )
        root_2 = q.claim_next_job("w-fb", lease_seconds=60)
        assert root_2 is not None
        q.complete_job(
            root_2["id"],
            "w-fb",
            next_jobs=[
                {
                    "job_type": "extract_frames",
                    "segment_index": 0,
                    "segment_start_seconds": 0.0,
                    "segment_end_seconds": 6.0,
                    "idempotency_key": f"{run_fb}:extract_frames:0",
                }
            ],
            run_status="archivo_validado",
        )
        settings_fb = WorkerSettings(
            _env_file=None,
            supabase_url="http://127.0.0.1:54521",
            supabase_service_role_key="dummy-key",
            database_url=DATABASE_URL,
            worker_id="w-fb",
            worker_cache_dir=str(tmp_path),
            min_blur_variance=0.0,
            min_brightness_mean=0.0,
            max_brightness_mean=255.0,
            max_overexposed_ratio=1.0,
            visual_stopped_mad_threshold=0.0,
            model_path=str(tmp_path / "missing.onnx"),
            model_confidence_threshold=0.25,
        )
        j_ext_2 = q.claim_next_job("w-fb", lease_seconds=60, job_types=["extract_frames"])
        assert j_ext_2 is not None
        handle_extract_frames(j_ext_2, q, settings_fb, lambda: False)
        j_det_2 = q.claim_next_job("w-fb", lease_seconds=60, job_types=["detect_defects"])
        assert j_det_2 is not None
        with pytest.raises(DetectorUnavailableError, match="missing.onnx"):
            handle_detect_defects(j_det_2, q, settings_fb, lambda: False)

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            row_real = conn.execute(
                """
                select model_name, model_version, is_simulated, license_status, quality_summary
                from public.processing_runs
                where id = %s
                """,
                (run_real,),
            ).fetchone()
            row_fb = conn.execute(
                """
                select model_name, model_version, is_simulated, license_status, quality_summary
                from public.processing_runs
                where id = %s
                """,
                (run_fb,),
            ).fetchone()

        assert row_real is not None
        assert row_real["model_name"] == "rfdetr-small-rdd2022"
        assert row_real["model_version"] == "0.1.0-rdd2022"
        assert row_real["is_simulated"] is False
        assert row_real["license_status"] == "internal_review"
        assert float(row_real["quality_summary"]["confidence_threshold"]) == 0.25

        assert row_fb is not None
        assert row_fb["model_name"] == "rfdetr-small-rdd2022"
        assert row_fb["model_version"] == "0.1.0-fallback"
        assert row_fb["is_simulated"] is False
    finally:
        _cleanup_fixture(DATABASE_URL, fx)


def test_detect_defects_with_invalid_metadata_fails_run_non_recoverable(
    tmp_path: Path,
) -> None:
    """Con .onnx existente y .json con clases cruzadas, la corrida falla en error_no_recuperable."""
    assert DATABASE_URL is not None
    if not shutil.which("ffmpeg"):
        pytest.skip("ffmpeg no disponible")

    onnx_path = tmp_path / "rfdetr_bad_meta.onnx"
    meta_path = tmp_path / "rfdetr_bad_meta.json"
    dets_tensor = helper.make_tensor(
        "const_dets", TensorProto.FLOAT, [1, 1, 4], [0.30, 0.70, 0.30, 0.25]
    )
    labels_tensor = helper.make_tensor(
        "const_labels", TensorProto.FLOAT, [1, 1, 4], [2.2, -5.0, -5.0, -5.0]
    )
    graph = helper.make_graph(
        [
            helper.make_node("Constant", inputs=[], outputs=["dets"], value=dets_tensor),
            helper.make_node("Constant", inputs=[], outputs=["labels"], value=labels_tensor),
        ],
        "TinyBadMeta",
        [helper.make_tensor_value_info("images", TensorProto.FLOAT, [1, 3, 64, 64])],
        [
            helper.make_tensor_value_info("dets", TensorProto.FLOAT, [1, 1, 4]),
            helper.make_tensor_value_info("labels", TensorProto.FLOAT, [1, 1, 4]),
        ],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    onnx.save(model, str(onnx_path))
    meta_path.write_text(
        json.dumps(
            {
                "model_name": "rfdetr-small-rdd2022",
                "model_version": "0.1.0-rdd2022",
                "license": "CC BY-SA 4.0 – RDD2022 – internal_review",
                "license_status": "internal_review",
                "classes": ["D10", "D00", "D20", "D40"],  # orden cruzado a propósito
                "confidence_threshold": 0.25,
                "class_index_offset": 0,
            }
        ),
        encoding="utf-8",
    )

    fx = _create_fixture(DATABASE_URL, duration_seconds=6.0)
    try:
        raw_video = tmp_path / "src_bad_meta.mp4"
        proc = subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-v",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x120:rate=10:duration=6",
                "-c:v",
                "libx264",
                str(raw_video),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, proc.stderr
        real_sha = hashlib.sha256(raw_video.read_bytes()).hexdigest()
        raw_video.replace(tmp_path / f"{fx.video_id}-{real_sha}.video")

        q = QueueClient(DATABASE_URL)
        q.record_video_sha256(fx.video_id, real_sha)
        q.update_video_probe_metadata(
            fx.video_id,
            duration_seconds=6.0,
            width=160,
            height=120,
            fps=10.0,
            codec="h264",
            has_embedded_gps=False,
            recorded_at=datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC),
            rotation_degrees=0,
            is_vfr=False,
            time_offset_seconds=0.0,
        )

        run_id = _enqueue_as_user(
            DATABASE_URL,
            fx,
            model_name="rfdetr-small-rdd2022",
            model_version="0.1.0-rdd2022",
        )
        root = q.claim_next_job("w-bad-meta", lease_seconds=60)
        assert root is not None
        q.complete_job(
            root["id"],
            "w-bad-meta",
            next_jobs=[
                {
                    "job_type": "extract_frames",
                    "segment_index": 0,
                    "segment_start_seconds": 0.0,
                    "segment_end_seconds": 6.0,
                    "idempotency_key": f"{run_id}:extract_frames:0",
                }
            ],
            run_status="archivo_validado",
        )

        settings = WorkerSettings(
            _env_file=None,
            supabase_url="http://127.0.0.1:54521",
            supabase_service_role_key="dummy-key",
            database_url=DATABASE_URL,
            worker_id="w-bad-meta",
            worker_cache_dir=str(tmp_path),
            min_blur_variance=0.0,
            min_brightness_mean=0.0,
            max_brightness_mean=255.0,
            max_overexposed_ratio=1.0,
            visual_stopped_mad_threshold=0.0,
            model_path=str(onnx_path),
            model_metadata_path=str(meta_path),
            model_confidence_threshold=0.25,
        )
        runner = WorkerRunner(settings, queue=q)
        assert runner.process_one(job_types=["extract_frames"]) is True
        assert runner.process_one(job_types=["detect_defects"]) is True

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            run_row = conn.execute(
                "select status, is_simulated from public.processing_runs where id = %s",
                (run_id,),
            ).fetchone()
            det_job = conn.execute(
                """
                select status, error_message
                from public.processing_jobs
                where run_id = %s and job_type = 'detect_defects'
                """,
                (run_id,),
            ).fetchone()
            obs_cnt = conn.execute(
                "select count(*)::int as cnt from public.observations where run_id = %s",
                (run_id,),
            ).fetchone()["cnt"]

        assert run_row is not None
        assert run_row["status"] == "error_no_recuperable"
        assert det_job is not None
        assert det_job["status"] == "failed"
        assert "['D00', 'D10', 'D20', 'D40']" in str(det_job["error_message"])
        assert obs_cnt == 0
    finally:
        _cleanup_fixture(DATABASE_URL, fx)
