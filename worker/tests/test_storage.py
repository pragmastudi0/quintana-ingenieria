import hashlib
from pathlib import Path

import httpx
import pytest

from vial_worker.storage import (
    JobCancelledError,
    NonRecoverableStorageError,
    cleanup_video_cache,
    download_and_cache_gps,
    download_and_hash_video,
    save_local_frame,
)


def test_streaming_sha256_cache_hit_and_cleanup(tmp_path: Path) -> None:
    payload = b"chunk-a-" * 5000 + b"chunk-b-" * 5000
    expected_sha = hashlib.sha256(payload).hexdigest()
    requests_made = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal requests_made
        requests_made += 1
        assert request.headers["authorization"] == "Bearer srv-key"
        return httpx.Response(200, content=payload)

    client = httpx.Client(transport=httpx.MockTransport(handler))

    first = download_and_hash_video(
        supabase_url="http://127.0.0.1:54521",
        service_role_key="srv-key",
        bucket="survey-videos",
        storage_path="org/s/v/video.mp4",
        video_id="vid-1",
        worker_id="w-1",
        cache_dir=tmp_path,
        client=client,
    )
    assert first.sha256 == expected_sha
    assert first.size_bytes == len(payload)
    assert first.cache_hit is False
    assert first.path.is_file()
    assert requests_made == 1

    # Segunda llamada con expected_sha256 usa caché local sin llamar a Storage
    second = download_and_hash_video(
        supabase_url="http://127.0.0.1:54521",
        service_role_key="srv-key",
        bucket="survey-videos",
        storage_path="org/s/v/video.mp4",
        video_id="vid-1",
        worker_id="w-1",
        cache_dir=tmp_path,
        expected_sha256=expected_sha,
        client=client,
    )
    assert second.cache_hit is True
    assert second.path == first.path
    assert requests_made == 1

    removed = cleanup_video_cache(tmp_path, sha256=expected_sha, video_id="vid-1")
    assert removed == 1
    assert not first.path.exists()


def test_streaming_download_abort_cleans_part_file(tmp_path: Path) -> None:
    payload = b"x" * 2048

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=payload)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    calls = 0

    def cancel_after_first_chunk() -> bool:
        nonlocal calls
        calls += 1
        return calls >= 2

    with pytest.raises(JobCancelledError):
        download_and_hash_video(
            supabase_url="http://127.0.0.1:54521",
            service_role_key="srv-key",
            bucket="survey-videos",
            storage_path="org/s/v/video.mp4",
            video_id="vid-cancel",
            worker_id="w-1",
            cache_dir=tmp_path,
            chunk_size_bytes=512,
            cancel_check=cancel_after_first_chunk,
            client=client,
        )

    assert list(tmp_path.glob("*")) == []


def test_gpx_downloaded_once_per_run_and_404_is_non_recoverable(tmp_path: Path) -> None:
    gpx_payload = b"<gpx/>"
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if "missing.mp4" in str(request.url):
            return httpx.Response(404, json={"error": "not_found"})
        if "bad.gpx" in str(request.url):
            return httpx.Response(400, json={"error": "bad_request"})
        return httpx.Response(200, content=gpx_payload)

    client = httpx.Client(transport=httpx.MockTransport(handler))

    # GPX se descarga una sola vez por corrida (tramo 0) y se reutiliza en tramos siguientes
    data_0, hit_0 = download_and_cache_gps(
        supabase_url="http://127.0.0.1:54521",
        service_role_key="srv-key",
        storage_path="org/s/track.gpx",
        run_id="run-123",
        cache_dir=tmp_path,
        client=client,
    )
    data_1, hit_1 = download_and_cache_gps(
        supabase_url="http://127.0.0.1:54521",
        service_role_key="srv-key",
        storage_path="org/s/track.gpx",
        run_id="run-123",
        cache_dir=tmp_path,
        client=client,
    )
    assert data_0 == gpx_payload and hit_0 is False
    assert data_1 == gpx_payload and hit_1 is True
    assert calls == 1

    # Guardar frame local y limpiar caché del video/GPX sin borrar frames locales
    frame_path = save_local_frame(tmp_path, "run-123", 1000, b"jpeg-bytes")
    assert frame_path.is_file()
    cleanup_video_cache(tmp_path, run_id="run-123", remove_local_frames=False)
    assert not (tmp_path / "run-123.gpx").exists()
    assert frame_path.is_file()

    # 404 en video y 400 en GPX disparan NonRecoverableStorageError
    with pytest.raises(NonRecoverableStorageError):
        download_and_hash_video(
            supabase_url="http://127.0.0.1:54521",
            service_role_key="srv-key",
            bucket="survey-videos",
            storage_path="org/s/v/missing.mp4",
            video_id="vid-404",
            worker_id="w-1",
            cache_dir=tmp_path,
            client=client,
        )

    with pytest.raises(NonRecoverableStorageError):
        download_and_cache_gps(
            supabase_url="http://127.0.0.1:54521",
            service_role_key="srv-key",
            storage_path="org/s/bad.gpx",
            run_id="run-400",
            cache_dir=tmp_path,
            client=client,
        )
