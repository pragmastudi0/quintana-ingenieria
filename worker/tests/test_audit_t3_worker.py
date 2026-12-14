"""Auditoría 2026-12-10 — Tanda 3, worker.

A-06: un JobCancelledError sin cancelación real borraba los fotogramas locales y al reintentar
      los JPEG faltantes se salteaban en silencio.
M-09: sin recolector de caché; recalc-<run>.gpx nunca se borraba.
M-13: el detector podía cambiar entre tramos o caer al simulado; acordado: siempre real, sin
      caída automática al simulado.
M-14: la decisión de «último trabajo» se tomaba fuera de complete_job.
M-15: al reintentar render_labeled_video se volvía a subir con x-upsert.
B-06: se agrupaba dentro de cada tramo, no por corrida.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import numpy as np
import psycopg
import pytest
from psycopg.rows import dict_row
from test_detector_and_grouping import _build_tiny_rfdetr_onnx_model
from test_queue_integration import _cleanup_fixture, _create_fixture, _enqueue_as_user

from vial_worker import handlers, runner
from vial_worker.config import WorkerSettings
from vial_worker.detector import (
    Detection,
    Detector,
    DetectorMetadata,
    DetectorUnavailableError,
    MockDetector,
    load_detector,
)
from vial_worker.queue import QueueClient
from vial_worker.storage import (
    JobCancelledError,
    cleanup_video_cache,
    collect_cache_garbage,
    upload_derivative_video,
)

DATABASE_URL = os.environ.get("DATABASE_URL")


def _settings(tmp_path: Path, **kw: Any) -> WorkerSettings:
    base: dict[str, Any] = dict(
        _env_file=None,
        supabase_url="http://127.0.0.1:54521",
        supabase_service_role_key="srv-key",
        database_url=DATABASE_URL or "postgresql://postgres:postgres@127.0.0.1:54522/postgres",
        worker_id="w-t3",
        worker_cache_dir=str(tmp_path),
    )
    base.update(kw)
    return WorkerSettings(**base)


class _RunnerQueue:
    """Cola falsa para el runner: registra fail_job y responde si la corrida está cancelada."""

    def __init__(self, *, cancelled: bool) -> None:
        self.cancelled = cancelled
        self.fail_calls: list[dict[str, Any]] = []

    def renew_job_lease(self, *a: Any, **k: Any) -> bool:
        return True

    def is_run_cancelled(self, run_id: Any) -> bool:
        return self.cancelled

    def count_pending_jobs(self, *a: Any, **k: Any) -> int:
        return 0

    def get_video_record(self, video_id: Any) -> Any:
        return SimpleNamespace(sha256="a" * 64)

    def fail_job(self, job_id: Any, worker_id: str, msg: str, **kw: Any) -> dict[str, Any]:
        self.fail_calls.append({"msg": msg, **kw})
        return {"status": "queued"}


def _job() -> dict[str, Any]:
    return {
        "id": str(uuid.uuid4()),
        "run_id": str(uuid.uuid4()),
        "video_id": str(uuid.uuid4()),
        "org_id": str(uuid.uuid4()),
        "job_type": "detect_defects",
        "segment_index": 0,
    }


def _frames_dir(tmp_path: Path, run_id: str) -> Path:
    d = tmp_path / "frames" / run_id
    d.mkdir(parents=True)
    (d / "frame_0000001000.jpg").write_bytes(b"jpeg")
    return d


# --------------------------------------------------------------------------- A-06


def test_a06_stop_without_real_cancellation_keeps_frames_and_requeues(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    job = _job()
    frames = _frames_dir(tmp_path, job["run_id"])
    q = _RunnerQueue(cancelled=False)

    def _boom(*a: Any, **k: Any) -> None:
        raise JobCancelledError("Trabajo interrumpido (SIGTERM)")

    monkeypatch.setattr(runner, "dispatch_job", _boom)
    runner.WorkerRunner(_settings(tmp_path), queue=q)._execute_claimed_job(job)  # type: ignore[arg-type]

    assert frames.exists() and any(frames.iterdir()), "no se pueden borrar fotogramas a reintentar"
    assert len(q.fail_calls) == 1
    assert not q.fail_calls[0].get("non_recoverable")


def test_a06_real_cancellation_removes_frames(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    job = _job()
    frames = _frames_dir(tmp_path, job["run_id"])
    q = _RunnerQueue(cancelled=True)

    def _boom(*a: Any, **k: Any) -> None:
        raise JobCancelledError("Corrida cancelada")

    monkeypatch.setattr(runner, "dispatch_job", _boom)
    runner.WorkerRunner(_settings(tmp_path), queue=q)._execute_claimed_job(job)  # type: ignore[arg-type]

    assert not frames.exists()


def test_a06_recoverable_failure_never_removes_frames(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    job = _job()
    frames = _frames_dir(tmp_path, job["run_id"])
    q = _RunnerQueue(cancelled=False)
    q.fail_job = lambda *a, **k: {"status": "failed"}  # type: ignore[method-assign]

    def _boom(*a: Any, **k: Any) -> None:
        raise RuntimeError("falla transitoria")

    monkeypatch.setattr(runner, "dispatch_job", _boom)
    runner.WorkerRunner(_settings(tmp_path), queue=q)._execute_claimed_job(job)  # type: ignore[arg-type]
    assert frames.exists()


class _DetectQueue:
    """Cola falsa mínima para detect_defects con un fotograma listado."""

    def __init__(self, run_id: str, video_id: str) -> None:
        self.run_id = run_id
        self.video_id = video_id

    def get_run_record(self, run_id: Any) -> Any:
        return SimpleNamespace(
            id=run_id, model_name="mock", model_version="0.1.0", status="procesando"
        )

    def get_video_record(self, video_id: Any) -> Any:
        return SimpleNamespace(
            id=self.video_id,
            org_id=str(uuid.uuid4()),
            survey_id=str(uuid.uuid4()),
            duration_seconds=10.0,
            sha256="a" * 64,
        )

    def get_survey_record(self, survey_id: Any) -> Any:
        return SimpleNamespace(route_id=None, direction="ascendente")

    def log_event(self, **k: Any) -> None:
        return None

    def list_run_frames_for_segment(self, *a: Any, **k: Any) -> list[dict[str, Any]]:
        return [
            {
                "id": str(uuid.uuid4()),
                "frame_index": 10,
                "timestamp_ms": 1000,
                "survey_timestamp_ms": 1000,
                "storage_path": "org/s/r/f.jpg",
                "sha256": "b" * 64,
                "width": 64,
                "height": 64,
                "lat": -31.4,
                "lon": -64.1,
                "chainage_km": 10.0,
                "chainage_is_estimated": True,
                "position_confidence": "B",
                "captured_at": None,
                "blur_score": 100.0,
                "axis_distance_m": None,
                "is_off_route": False,
                "detected_direction": None,
            }
        ]


def test_a06_detect_fails_when_a_listed_jpeg_is_missing(tmp_path: Path) -> None:
    run_id, video_id = str(uuid.uuid4()), str(uuid.uuid4())
    (tmp_path / "frames" / run_id).mkdir(parents=True)
    job = {
        "id": str(uuid.uuid4()),
        "run_id": run_id,
        "video_id": video_id,
        "org_id": str(uuid.uuid4()),
        "segment_index": 0,
        "segment_start_seconds": 0.0,
        "segment_end_seconds": None,
    }
    with pytest.raises(RuntimeError, match="fotograma local"):
        handlers.handle_detect_defects(
            job,
            _DetectQueue(run_id, video_id),  # type: ignore[arg-type]
            _settings(tmp_path, simulate_step_delay_seconds=0.0),
            lambda: False,
        )


# --------------------------------------------------------------------------- M-09


def _touch(path: Path, size: int, age_hours: float) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)
    ts = time.time() - age_hours * 3600.0
    os.utime(path, (ts, ts))


def test_m09_cleanup_removes_recalc_gpx(tmp_path: Path) -> None:
    run_id = str(uuid.uuid4())
    recalc = tmp_path / f"recalc-{run_id}.gpx"
    recalc.write_text("<gpx/>")
    cleanup_video_cache(tmp_path, run_id=run_id)
    assert not recalc.exists()


def test_m09_collector_removes_entries_older_than_max_age(tmp_path: Path) -> None:
    _touch(tmp_path / "v1-aaa.video", 10, age_hours=72)
    _touch(tmp_path / "frames" / "run-old" / "frame_0000000001.jpg", 10, age_hours=72)
    os.utime(tmp_path / "frames" / "run-old", (time.time() - 72 * 3600,) * 2)
    _touch(tmp_path / "recalc-run-old.gpx", 10, age_hours=72)
    _touch(tmp_path / "v2-bbb.video", 10, age_hours=1)

    removed = collect_cache_garbage(tmp_path, max_bytes=10**9, max_age_hours=48)

    assert removed >= 3
    assert not (tmp_path / "v1-aaa.video").exists()
    assert not (tmp_path / "frames" / "run-old").exists()
    assert not (tmp_path / "recalc-run-old.gpx").exists()
    assert (tmp_path / "v2-bbb.video").exists()


def test_m09_collector_evicts_oldest_until_under_max_bytes(tmp_path: Path) -> None:
    _touch(tmp_path / "a-1.video", 100, age_hours=5)
    _touch(tmp_path / "b-2.video", 100, age_hours=4)
    _touch(tmp_path / "c-3.video", 100, age_hours=3)
    _touch(tmp_path / "frames" / "run-p" / "frame_0000000001.jpg", 100, age_hours=6)

    collect_cache_garbage(
        tmp_path,
        max_bytes=200,
        max_age_hours=48,
        protect_run_ids={"run-p"},
    )

    assert (tmp_path / "frames" / "run-p").exists(), "la corrida protegida no se toca"
    assert not (tmp_path / "a-1.video").exists()
    assert not (tmp_path / "b-2.video").exists()
    assert (tmp_path / "c-3.video").exists()


def test_m09_settings_and_runner_run_the_collector(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = _settings(tmp_path)
    assert s.cache_max_bytes > 0
    assert s.cache_max_age_hours > 0

    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(runner, "dispatch_job", lambda *a, **k: None)
    monkeypatch.setattr(
        runner, "collect_cache_garbage", lambda *a, **k: calls.append(k) or 0
    )
    runner.WorkerRunner(s, queue=_RunnerQueue(cancelled=False))._execute_claimed_job(_job())  # type: ignore[arg-type]
    assert len(calls) == 1


# --------------------------------------------------------------------------- M-13


def _tiny_model(tmp_path: Path, version: str = "0.1.0-rdd2022") -> tuple[Path, Path]:
    onnx_path = tmp_path / "rfdetr.onnx"
    meta_path = tmp_path / "rfdetr.json"
    _build_tiny_rfdetr_onnx_model(onnx_path)
    meta_path.write_text(
        json.dumps(
            {
                "model_name": "rfdetr-small-rdd2022",
                "model_version": version,
                "license": "CC BY-SA 4.0 – RDD2022 – internal_review",
                "license_status": "internal_review",
                "classes": ["D00", "D10", "D20", "D40"],
                "confidence_threshold": 0.25,
                "input_size": [64, 64],
                "output_format": "rfdetr",
                "normalization": "imagenet",
                "class_index_offset": 0,
            }
        ),
        encoding="utf-8",
    )
    return onnx_path, meta_path


def test_m13_missing_real_model_is_an_error_not_a_simulated_fallback(tmp_path: Path) -> None:
    s = _settings(tmp_path, model_path=str(tmp_path / "no_existe.onnx"))
    with pytest.raises(DetectorUnavailableError, match="no_existe.onnx"):
        load_detector(
            s,
            requested_model_name="rfdetr-small-rdd2022",
            requested_model_version="0.1.0-rdd2022",
        )

    s_empty = _settings(tmp_path, model_path=None)
    with pytest.raises(DetectorUnavailableError):
        load_detector(s_empty, requested_model_name="rfdetr-small-rdd2022")


def test_m13_loaded_model_must_match_requested_version(tmp_path: Path) -> None:
    onnx_path, meta_path = _tiny_model(tmp_path, version="0.1.0-rdd2022")
    s = _settings(tmp_path, model_path=str(onnx_path), model_metadata_path=str(meta_path))
    with pytest.raises(DetectorUnavailableError, match="0.2.0"):
        load_detector(
            s,
            requested_model_name="rfdetr-small-rdd2022",
            requested_model_version="0.2.0",
        )
    ok = load_detector(
        s, requested_model_name="rfdetr-small-rdd2022", requested_model_version="0.1.0-rdd2022"
    )
    assert ok.metadata.is_simulated is False


def test_m13_detector_unavailable_is_non_recoverable_in_runner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    q = _RunnerQueue(cancelled=False)

    def _boom(*a: Any, **k: Any) -> None:
        raise DetectorUnavailableError("modelo no disponible")

    monkeypatch.setattr(runner, "dispatch_job", _boom)
    runner.WorkerRunner(_settings(tmp_path), queue=q)._execute_claimed_job(_job())  # type: ignore[arg-type]
    assert q.fail_calls and q.fail_calls[0].get("non_recoverable") is True


def test_m13_handler_rejects_detector_that_differs_from_the_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id, video_id = str(uuid.uuid4()), str(uuid.uuid4())
    monkeypatch.setattr(
        handlers, "load_detector", lambda *a, **k: MockDetector(model_version="9.9.9")
    )
    job = {
        "id": str(uuid.uuid4()),
        "run_id": run_id,
        "video_id": video_id,
        "org_id": str(uuid.uuid4()),
        "segment_index": 1,
        "segment_start_seconds": 0.0,
        "segment_end_seconds": None,
    }
    with pytest.raises(DetectorUnavailableError):
        handlers.handle_detect_defects(
            job,
            _DetectQueue(run_id, video_id),  # type: ignore[arg-type]
            _settings(tmp_path, simulate_step_delay_seconds=0.0),
            lambda: False,
        )


# --------------------------------------------------------------------------- M-15


class _RenderQueue:
    def __init__(self, existing: dict[str, Any] | None) -> None:
        self.existing = existing
        self.inserted: list[dict[str, Any]] = []
        self.completed: list[dict[str, Any]] = []

    def get_video_record(self, video_id: Any) -> Any:
        return SimpleNamespace(
            id=video_id,
            org_id="org",
            survey_id="srv",
            storage_bucket="survey-videos",
            storage_path="org/srv/v.mp4",
            sha256="a" * 64,
            duration_seconds=10.0,
            time_offset_seconds=0.0,
        )

    def get_survey_record(self, survey_id: Any) -> Any:
        return SimpleNamespace(
            route_code="RP1",
            route_name="Ruta",
            direction="ascendente",
            gps_time_offset_seconds=0.0,
            km_from=None,
            km_to=None,
        )

    def list_survey_videos(self, survey_id: Any) -> list[Any]:
        return []

    def renew_job_lease(self, *a: Any, **k: Any) -> bool:
        return True

    def get_video_derivative(self, run_id: Any, derivative_type: str) -> dict[str, Any] | None:
        return self.existing

    def insert_video_derivative(self, row: dict[str, Any]) -> Any:
        self.inserted.append(row)
        return uuid.uuid4()

    def count_pending_jobs(self, *a: Any, **k: Any) -> int:
        return 0

    def complete_job(self, *a: Any, **k: Any) -> dict[str, Any]:
        self.completed.append(k)
        return {"status": "completed"}

    def get_run_record(self, run_id: Any) -> Any:
        return SimpleNamespace(status="procesando")


def _patch_render(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, uploads: list[str]) -> None:
    src = tmp_path / "src.video"
    src.write_bytes(b"video")
    monkeypatch.setattr(
        handlers,
        "download_and_hash_video",
        lambda **k: SimpleNamespace(path=src, sha256="a" * 64),
    )
    monkeypatch.setattr(
        handlers,
        "probe_video",
        lambda p: SimpleNamespace(duration_seconds=10.0, width=320, height=240),
    )
    monkeypatch.setattr(handlers, "_resolve_video_start_utc", lambda *a, **k: None)
    monkeypatch.setattr(handlers, "_load_gps_points", lambda **k: ([], "none", None))
    monkeypatch.setattr(
        handlers,
        "assess_gps_sync",
        lambda *a, **k: SimpleNamespace(
            effective_video_start_utc=None, anchored_without_video_clock=False
        ),
    )
    monkeypatch.setattr(handlers, "_resolve_active_calibration", lambda **k: (None, None, None))
    monkeypatch.setattr(handlers, "generate_chainage_ass", lambda **k: "")

    def _render(**k: Any) -> Any:
        out: Path = k["output_path"]
        out.write_bytes(b"mp4")
        return SimpleNamespace(
            output_path=out,
            sha256=hashlib.sha256(b"mp4").hexdigest(),
            file_size_bytes=3,
            width=320,
            height=240,
            duration_seconds=10.0,
            crf=23,
            encoding_ms=10,
        )

    monkeypatch.setattr(handlers, "render_labeled_video", _render)
    monkeypatch.setattr(
        handlers,
        "upload_derivative_video",
        lambda **k: uploads.append(k["storage_path"]) or k["storage_path"],
    )


def _render_job() -> dict[str, Any]:
    return {
        "id": "11111111-2222-4333-8444-555555555555",
        "run_id": str(uuid.uuid4()),
        "video_id": str(uuid.uuid4()),
        "org_id": "org",
        "attempts": 2,
    }


def test_m15_retry_does_not_upload_again_when_the_row_exists(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    uploads: list[str] = []
    _patch_render(monkeypatch, tmp_path, uploads)
    q = _RenderQueue(existing={"id": str(uuid.uuid4()), "sha256": "f" * 64})
    handlers.handle_render_labeled_video(_render_job(), q, _settings(tmp_path), lambda: False)  # type: ignore[arg-type]
    assert uploads == []
    assert q.inserted == []
    assert len(q.completed) == 1


def test_m15_upload_path_is_unique_per_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    uploads: list[str] = []
    _patch_render(monkeypatch, tmp_path, uploads)
    q = _RenderQueue(existing=None)
    job = _render_job()
    handlers.handle_render_labeled_video(job, q, _settings(tmp_path), lambda: False)  # type: ignore[arg-type]
    assert len(uploads) == 1
    assert uploads[0] != f"org/srv/{job['run_id']}/labeled_1080p.mp4"
    assert "11111111" in uploads[0] and "a2" in uploads[0]
    assert q.inserted[0]["storage_path"] == uploads[0]


def test_m15_derivative_upload_never_overwrites(tmp_path: Path) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"Key": "x"})

    f = tmp_path / "d.mp4"
    f.write_bytes(b"mp4")
    upload_derivative_video(
        supabase_url="http://127.0.0.1:54521",
        service_role_key="k",
        storage_path="org/s/r/x.mp4",
        file_path=f,
        client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    assert seen[0].headers.get("x-upsert") == "false"


# --------------------------------------------------------------------------- M-14 + B-06


class _BoxDetector(Detector):
    """Detector de prueba: un bache fijo visible entre 3,5 y 6,5 s (cruza el corte de tramos)."""

    def __init__(self, model_version: str) -> None:
        self._meta = DetectorMetadata(
            model_name="mock",
            model_version=model_version,
            license_status="simulated",
            is_simulated=True,
            classes=("D00", "D10", "D20", "D40"),
            confidence_threshold=0.5,
            license_name="prueba",
        )

    @property
    def metadata(self) -> DetectorMetadata:
        return self._meta

    def detect(self, bgr: np.ndarray, *, frame_key: str) -> list[Detection]:
        ts_ms = int(frame_key.rsplit("@", 1)[-1]) if "@" in frame_key else -1
        if 3500 <= ts_ms <= 6500:
            return [Detection("D40", "bache", "baches", 0.8, (140, 150, 180, 180), "media")]
        return []


@pytest.mark.skipif(not DATABASE_URL, reason="requiere DATABASE_URL (la compuerta lo define)")
@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg requerido")
def test_m14_b06_two_detect_jobs_close_the_run_and_group_across_segments(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert DATABASE_URL is not None
    from vial_worker.handlers import handle_detect_defects, handle_extract_frames

    fx = _create_fixture(DATABASE_URL, duration_seconds=10.0)
    try:
        pts = "".join(
            f'<trkpt lat="{-31.42 + s * 0.00004:.6f}" lon="-64.188000">'
            f"<time>2026-12-09T12:00:{s:02d}Z</time></trkpt>"
            for s in range(0, 11)
        )
        gpx = (
            '<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" '
            f'xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>{pts}</trkseg></trk></gpx>'
        ).encode()
        with psycopg.connect(DATABASE_URL) as conn:
            conn.execute(
                "update public.surveys set km_from = 10, km_to = 10.5, gps_source = 'gpx', "
                "external_gps_path = %s where id = %s",
                (f"{fx.org_id}/{fx.survey_id}/r.gpx", fx.survey_id),
            )
            conn.commit()

        raw = tmp_path / "src.mp4"
        proc = subprocess.run(
            ["ffmpeg", "-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i",
             "testsrc=size=320x240:rate=10:duration=10", "-c:v", "libx264", str(raw)],
            capture_output=True, text=True, check=False,
        )
        assert proc.returncode == 0, proc.stderr
        sha = hashlib.sha256(raw.read_bytes()).hexdigest()
        raw.replace(tmp_path / f"{fx.video_id}-{sha}.video")

        q = QueueClient(DATABASE_URL)
        q.record_video_sha256(fx.video_id, sha)
        q.update_video_probe_metadata(
            fx.video_id, duration_seconds=10.0, width=320, height=240, fps=10.0,
            codec="h264", has_embedded_gps=False,
            recorded_at=datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC),
            rotation_degrees=0, is_vfr=False, time_offset_seconds=0.0,
        )
        monkeypatch.setattr(handlers, "download_and_cache_gps", lambda **k: (gpx, False))
        monkeypatch.setattr(handlers, "upload_evidence_frame", lambda **k: k["storage_path"])
        monkeypatch.setattr(handlers, "load_detector", lambda *a, **k: _BoxDetector("0.7.0"))
        orig_detect_key = handlers._detection_frame_key
        monkeypatch.setattr(
            handlers,
            "_detection_frame_key",
            lambda video_id, row, seg_idx, seq_idx, simulated: (
                orig_detect_key(video_id, row, seg_idx, seq_idx, simulated)
                + f"@{int(row['timestamp_ms'])}"
            ),
        )

        run_id = _enqueue_as_user(DATABASE_URL, fx, model_version="0.7.0")
        root = q.claim_next_job("w-a", lease_seconds=120)
        assert root is not None
        q.complete_job(
            root["id"], "w-a",
            next_jobs=[
                {"job_type": "extract_frames", "segment_index": i,
                 "segment_start_seconds": 5.0 * i, "segment_end_seconds": 5.0 * (i + 1),
                 "idempotency_key": f"{run_id}:extract_frames:{i}"}
                for i in (0, 1)
            ],
            run_status="archivo_validado",
        )
        settings = _settings(tmp_path, database_url=DATABASE_URL, min_blur_variance=10.0,
                             worker_id="w-a")
        settings_b = _settings(tmp_path, database_url=DATABASE_URL, min_blur_variance=10.0,
                               worker_id="w-b")
        for _ in range(2):
            ext = q.claim_next_job("w-a", lease_seconds=120, job_types=["extract_frames"])
            assert ext is not None
            handle_extract_frames(ext, q, settings, lambda: False)

        det_a = q.claim_next_job("w-a", lease_seconds=120, job_types=["detect_defects"])
        det_b = q.claim_next_job("w-b", lease_seconds=120, job_types=["detect_defects"])
        assert det_a is not None and det_b is not None

        # Carrera: el trabajo B termina entero mientras A ya decidió pero aún no cerró.
        class _RacingQueue(QueueClient):
            raced = False

            def complete_job(self, *a: Any, **k: Any) -> dict[str, Any]:
                if not _RacingQueue.raced:
                    _RacingQueue.raced = True
                    handle_detect_defects(det_b, QueueClient(DATABASE_URL), settings_b,
                                          lambda: False)
                return super().complete_job(*a, **k)

        handle_detect_defects(det_a, _RacingQueue(DATABASE_URL), settings, lambda: False)

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            run = conn.execute(
                "select status, model_name, model_version, detections_count "
                "from public.processing_runs where id = %s",
                (run_id,),
            ).fetchone()
            obs = conn.execute(
                "select chainage_start_km, chainage_end_km, metrics "
                "from public.observations where run_id = %s",
                (run_id,),
            ).fetchall()

        assert run is not None
        assert run["status"] == "revision_pendiente", "la corrida no puede quedar en procesando"
        assert (run["model_name"], run["model_version"]) == ("mock", "0.7.0")
        # B-06: el bache que cruza el corte de 5 s es una sola observación de la corrida.
        assert len(obs) == 1
        assert run["detections_count"] == 1
        assert obs[0]["chainage_start_km"] is not None
        assert obs[0]["chainage_end_km"] >= obs[0]["chainage_start_km"]
        assert obs[0]["metrics"]["grouped_frames_count"] >= 2
        assert not (tmp_path / "frames" / str(run_id)).exists()
    finally:
        _cleanup_fixture(DATABASE_URL, fx)
