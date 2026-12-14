"""Auditoría 2026-12-10 — Tanda 1, parte worker.

A-10: la caché local de videos no puede servir el archivo de otro video (de otra organización)
      solo porque alguien registró el mismo sha256.
B-03: el worker registra el sha256 del GPX que usa y rechaza un GPX que no coincide.
"""

from __future__ import annotations

import hashlib
import os
import uuid
from pathlib import Path
from types import SimpleNamespace

import httpx
import psycopg
import pytest
from test_queue_integration import _cleanup_fixture, _create_fixture

from vial_worker import handlers
from vial_worker.queue import QueueClient
from vial_worker.storage import NonRecoverableStorageError, download_and_hash_video

DATABASE_URL = os.environ.get("DATABASE_URL")


def _client_serving(payload: bytes, counter: list[int]) -> httpx.Client:
    def handler(request: httpx.Request) -> httpx.Response:
        counter.append(1)
        return httpx.Response(200, content=payload)

    return httpx.Client(transport=httpx.MockTransport(handler))


def test_a10_cache_is_not_shared_between_videos_with_same_declared_sha(tmp_path: Path) -> None:
    ajeno = b"VIDEO-DE-OTRA-ORGANIZACION" * 1000
    sha_ajeno = hashlib.sha256(ajeno).hexdigest()
    requests: list[int] = []

    # El worker procesó antes el video de la organización B: queda en caché.
    first = download_and_hash_video(
        supabase_url="http://127.0.0.1:54521",
        service_role_key="k",
        bucket="survey-videos",
        storage_path="orgB/s/v/b.mp4",
        video_id="video-org-b",
        worker_id="w",
        cache_dir=tmp_path,
        client=_client_serving(ajeno, requests),
    )
    assert first.sha256 == sha_ajeno

    # Otro video (organización A) declara el mismo sha: debe descargarse su propio archivo,
    # y como su contenido real es otro, el hash no coincide.
    propio = b"VIDEO-PROPIO" * 1000
    with pytest.raises(ValueError, match="no coincide"):
        download_and_hash_video(
            supabase_url="http://127.0.0.1:54521",
            service_role_key="k",
            bucket="survey-videos",
            storage_path="orgA/s/v/a.mp4",
            video_id="video-org-a",
            worker_id="w",
            cache_dir=tmp_path,
            expected_sha256=sha_ajeno,
            client=_client_serving(propio, requests),
        )
    assert len(requests) == 2, "no se puede reutilizar la caché de otro video"


def test_a10_cache_hit_still_works_for_the_same_video(tmp_path: Path) -> None:
    payload = b"MISMO-VIDEO" * 1000
    requests: list[int] = []
    kwargs = dict(
        supabase_url="http://127.0.0.1:54521",
        service_role_key="k",
        bucket="survey-videos",
        storage_path="org/s/v/a.mp4",
        video_id="video-1",
        worker_id="w",
        cache_dir=tmp_path,
    )
    first = download_and_hash_video(**kwargs, client=_client_serving(payload, requests))
    second = download_and_hash_video(
        **kwargs, expected_sha256=first.sha256, client=_client_serving(payload, requests)
    )
    assert second.cache_hit is True
    assert len(requests) == 1


def test_b03_load_gps_points_records_gpx_sha(monkeypatch: pytest.MonkeyPatch) -> None:
    gpx = (
        b'<?xml version="1.0"?><gpx><trk><trkseg>'
        b'<trkpt lat="-31.0" lon="-64.0"><time>2026-12-01T13:00:00Z</time></trkpt>'
        b'<trkpt lat="-31.0001" lon="-64.0"><time>2026-12-01T13:00:01Z</time></trkpt>'
        b"</trkseg></trk></gpx>"
    )
    monkeypatch.setattr(handlers, "download_and_cache_gps", lambda **_: (gpx, False))
    recorded: list[tuple[str, str, str]] = []

    class FakeQueue:
        def record_gps_sha256(self, survey_id: str, storage_path: str, sha256: str) -> str:
            recorded.append((survey_id, storage_path, sha256))
            return sha256

    survey = SimpleNamespace(id="s-1", external_gps_path="org/s-1/gpx/u-ruta.gpx")
    settings = SimpleNamespace(
        supabase_url="http://x",
        supabase_service_role_key=SimpleNamespace(get_secret_value=lambda: "k"),
        worker_cache_dir="/nonexistent",
    )
    points, source, _ = handlers._load_gps_points(
        survey=survey,
        video=SimpleNamespace(has_embedded_gps=False),
        video_path=Path("/nonexistent"),
        run_id="r-1",
        settings=settings,
        queue=FakeQueue(),
    )
    assert source == "gpx" and len(points) == 2
    assert recorded == [("s-1", "org/s-1/gpx/u-ruta.gpx", hashlib.sha256(gpx).hexdigest())]


@pytest.mark.skipif(not DATABASE_URL, reason="requiere DATABASE_URL (la compuerta lo define)")
def test_b03_record_gps_sha256_sets_once_and_rejects_mismatch() -> None:
    assert DATABASE_URL
    fx = _create_fixture(DATABASE_URL)
    path = f"{fx.org_id}/{fx.survey_id}/gpx/{uuid.uuid4()}-ruta.gpx"
    try:
        with psycopg.connect(DATABASE_URL) as conn:
            conn.execute(
                "update public.surveys set external_gps_path = %s, gps_source = 'gpx' "
                "where id = %s",
                (path, fx.survey_id),
            )
        queue = QueueClient(DATABASE_URL)
        sha_a = "a" * 64
        assert queue.record_gps_sha256(fx.survey_id, path, sha_a) == sha_a
        assert queue.record_gps_sha256(fx.survey_id, path, sha_a) == sha_a
        with pytest.raises(NonRecoverableStorageError):
            queue.record_gps_sha256(fx.survey_id, path, "b" * 64)
        with pytest.raises(NonRecoverableStorageError):
            queue.record_gps_sha256(fx.survey_id, "otra/ruta.gpx", sha_a)

        # Si se vincula otro GPX (ruta nueva), el sha anterior deja de valer.
        with psycopg.connect(DATABASE_URL) as conn:
            conn.execute(
                "update public.surveys set external_gps_path = %s where id = %s",
                (path + ".v2", fx.survey_id),
            )
            row = conn.execute(
                "select external_gps_sha256 from public.surveys where id = %s", (fx.survey_id,)
            ).fetchone()
        assert row is not None and row[0] is None
    finally:
        _cleanup_fixture(DATABASE_URL, fx)
