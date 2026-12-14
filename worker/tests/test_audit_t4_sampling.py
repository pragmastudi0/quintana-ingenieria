"""Auditoría 2026-12-10 — Tanda 4, M-17: test real del muestreo cada 3 m.

`test_parse_gpx_speeds_and_interpolate_midpoint` (antes `..._every_3m`) solo prueba el parser.
Este test corre `handle_extract_frames` sobre un video real a 30 fps con un GPX a ~60 km/h
(0,556 m por fotograma) y mide la distancia entre fotogramas guardados consecutivos.
"""

from __future__ import annotations

import hashlib
import math
import os
import shutil
import subprocess
from datetime import UTC, datetime
from pathlib import Path

import psycopg
import pytest
from psycopg.rows import dict_row
from test_queue_integration import _cleanup_fixture, _create_fixture, _enqueue_as_user

from vial_worker import handlers
from vial_worker.config import WorkerSettings
from vial_worker.queue import QueueClient

DATABASE_URL = os.environ.get("DATABASE_URL")
pytestmark = [
    pytest.mark.skipif(not DATABASE_URL, reason="DATABASE_URL requerida"),
    pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg requerido"),
]

LAT_STEP_PER_S = 0.00015  # ~16,7 m/s ≈ 60 km/h
FPS = 30


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6_371_008.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def test_extract_frames_samples_every_3_m_along_the_gps_track(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert DATABASE_URL is not None
    fx = _create_fixture(DATABASE_URL, duration_seconds=10.0)
    try:
        pts = "".join(
            f'<trkpt lat="{-31.42 + s * LAT_STEP_PER_S:.6f}" lon="-64.188000">'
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
             f"testsrc=size=320x240:rate={FPS}:duration=10", "-c:v", "libx264", str(raw)],
            capture_output=True, text=True, check=False,
        )
        assert proc.returncode == 0, proc.stderr
        sha = hashlib.sha256(raw.read_bytes()).hexdigest()
        raw.replace(tmp_path / f"{fx.video_id}-{sha}.video")

        q = QueueClient(DATABASE_URL)
        q.record_video_sha256(fx.video_id, sha)
        q.update_video_probe_metadata(
            fx.video_id, duration_seconds=10.0, width=320, height=240, fps=float(FPS),
            codec="h264", has_embedded_gps=False,
            recorded_at=datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC),
            rotation_degrees=0, is_vfr=False, time_offset_seconds=0.0,
        )
        monkeypatch.setattr(handlers, "download_and_cache_gps", lambda **k: (gpx, False))
        monkeypatch.setattr(handlers, "upload_evidence_frame", lambda **k: k["storage_path"])

        run_id = _enqueue_as_user(DATABASE_URL, fx, model_version="0.3.0")
        root = q.claim_next_job("w-3m", lease_seconds=120)
        assert root is not None
        q.complete_job(
            root["id"], "w-3m",
            next_jobs=[{
                "job_type": "extract_frames", "segment_index": 0,
                "segment_start_seconds": 0.0, "segment_end_seconds": 10.0,
                "idempotency_key": f"{run_id}:extract_frames:0",
            }],
            run_status="archivo_validado",
        )
        settings = WorkerSettings(
            _env_file=None,
            supabase_url="http://127.0.0.1:54521",
            supabase_service_role_key="dummy-key",
            database_url=DATABASE_URL,
            worker_id="w-3m",
            worker_cache_dir=str(tmp_path),
            min_blur_variance=10.0,
        )
        assert settings.sample_distance_meters == 3.0
        job = q.claim_next_job("w-3m", lease_seconds=120, job_types=["extract_frames"])
        assert job is not None
        handlers.handle_extract_frames(job, q, settings, lambda: False)

        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
            frames = conn.execute(
                "select frame_index, extensions.ST_Y(geom) as lat, extensions.ST_X(geom) as lon "
                "from public.video_frames where run_id = %s order by timestamp_ms",
                (run_id,),
            ).fetchall()
            mode = conn.execute(
                "select quality_summary ->> 'sampling_mode' as mode "
                "from public.processing_runs where id = %s",
                (run_id,),
            ).fetchone()

        assert frames, "no se guardó ningún fotograma"
        gaps = [
            _haversine_m(a["lat"], a["lon"], b["lat"], b["lon"])
            for a, b in zip(frames, frames[1:], strict=False)
        ]
        metres_per_frame = LAT_STEP_PER_S * 111_195 / FPS
        # Nunca menos de 3 m entre fotogramas guardados, y a lo sumo 3 m + un fotograma.
        assert min(gaps) >= 3.0 - 0.01, gaps
        assert max(gaps) <= 3.0 + metres_per_frame + 0.05, gaps
        # ~167 m recorridos / ~3,3 m ≈ 50 fotogramas (no 10 como el muestreo por tiempo).
        assert 45 <= len(frames) <= 56, len(frames)
        if mode is not None and mode["mode"] is not None:
            assert mode["mode"] == "distance_3m"
    finally:
        _cleanup_fixture(DATABASE_URL, fx)
