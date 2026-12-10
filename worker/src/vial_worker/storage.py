from __future__ import annotations

import hashlib
import shutil
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path

import httpx


class JobCancelledError(Exception):
    """Se lanza cuando la corrida fue cancelada o el arrendamiento se perdió."""


class NonRecoverableStorageError(Exception):
    """Error definitivo en Storage (p. ej. archivo inexistente HTTP 400/404)."""


@dataclass(frozen=True)
class CachedVideo:
    path: Path
    sha256: str
    size_bytes: int
    cache_hit: bool


def _cache_file_path(cache_dir: Path, video_id: str, sha256: str) -> Path:
    # Auditoría A-10: la caché se indexa por video y sha. Un sha declarado por otro video
    # (otra organización) nunca reutiliza este archivo.
    safe_video = "".join(c if c.isalnum() or c in "-_" else "_" for c in video_id)
    return cache_dir / f"{safe_video}-{sha256}.video"


def _gps_cache_file_path(cache_dir: Path, run_id: str) -> Path:
    return cache_dir / f"{run_id}.gpx"


def _part_file_path(cache_dir: Path, video_id: str, worker_id: str) -> Path:
    safe_worker = "".join(c if c.isalnum() or c in "-_" else "_" for c in worker_id)
    return cache_dir / f"{video_id}.{safe_worker}.part"


def build_storage_download_url(supabase_url: str, bucket: str, storage_path: str) -> str:
    clean_base = supabase_url.rstrip("/")
    clean_path = storage_path.lstrip("/")
    return f"{clean_base}/storage/v1/object/authenticated/{bucket}/{clean_path}"


def download_and_hash_video(
    *,
    supabase_url: str,
    service_role_key: str,
    bucket: str,
    storage_path: str,
    video_id: str,
    worker_id: str,
    cache_dir: str | Path,
    expected_sha256: str | None = None,
    cancel_check: Callable[[], bool] | None = None,
    chunk_size_bytes: int = 1024 * 1024,
    client: httpx.Client | None = None,
) -> CachedVideo:
    """Descarga por streaming calculando SHA-256 sin cargar el video en memoria.

    Si existe en caché local con el `expected_sha256`, reutiliza el archivo sin
    volver a consumir tráfico de salida. Ante 400/404 falla sin reintentar.
    """
    cache_root = Path(cache_dir)
    cache_root.mkdir(parents=True, exist_ok=True)

    if expected_sha256:
        cached = _cache_file_path(cache_root, video_id, expected_sha256)
        if cached.is_file() and cached.stat().st_size > 0:
            return CachedVideo(
                path=cached,
                sha256=expected_sha256,
                size_bytes=cached.stat().st_size,
                cache_hit=True,
            )

    url = build_storage_download_url(supabase_url, bucket, storage_path)
    headers = {
        "Authorization": f"Bearer {service_role_key}",
        "apikey": service_role_key,
    }
    part_path = _part_file_path(cache_root, video_id, worker_id)
    hasher = hashlib.sha256()
    total_bytes = 0

    own_client = client is None
    http_client = client or httpx.Client(timeout=httpx.Timeout(30.0, read=120.0))

    try:
        with http_client.stream("GET", url, headers=headers) as response:
            if response.status_code in (400, 404):
                raise NonRecoverableStorageError(
                    f"Archivo de video inexistente en Storage ({bucket}/{storage_path}): "
                    f"HTTP {response.status_code}"
                )
            response.raise_for_status()
            with part_path.open("wb") as fh:
                for chunk in response.iter_bytes(chunk_size=chunk_size_bytes):
                    if cancel_check and cancel_check():
                        raise JobCancelledError("Descarga interrumpida por cancelación")
                    if not chunk:
                        continue
                    fh.write(chunk)
                    hasher.update(chunk)
                    total_bytes += len(chunk)

        digest = hasher.hexdigest()
        if expected_sha256 and digest != expected_sha256:
            part_path.unlink(missing_ok=True)
            raise ValueError(
                f"SHA-256 descargado ({digest}) no coincide con el registrado ({expected_sha256})"
            )

        final_path = _cache_file_path(cache_root, video_id, digest)
        if final_path.exists():
            part_path.unlink(missing_ok=True)
        else:
            part_path.replace(final_path)

        return CachedVideo(
            path=final_path,
            sha256=digest,
            size_bytes=total_bytes,
            cache_hit=False,
        )
    except Exception:
        part_path.unlink(missing_ok=True)
        raise
    finally:
        if own_client:
            http_client.close()


def download_storage_bytes(
    *,
    supabase_url: str,
    service_role_key: str,
    bucket: str,
    storage_path: str,
    client: httpx.Client | None = None,
) -> bytes:
    """Descarga un archivo pequeño desde un bucket privado; 400/404 no es recuperable."""
    url = build_storage_download_url(supabase_url, bucket, storage_path)
    headers = {
        "Authorization": f"Bearer {service_role_key}",
        "apikey": service_role_key,
    }
    own_client = client is None
    http_client = client or httpx.Client(timeout=httpx.Timeout(20.0, read=60.0))
    try:
        response = http_client.get(url, headers=headers)
        if response.status_code in (400, 404):
            raise NonRecoverableStorageError(
                f"Archivo inexistente en Storage ({bucket}/{storage_path}): "
                f"HTTP {response.status_code}"
            )
        response.raise_for_status()
        return response.content
    finally:
        if own_client:
            http_client.close()


def download_and_cache_gps(
    *,
    supabase_url: str,
    service_role_key: str,
    storage_path: str,
    run_id: str,
    cache_dir: str | Path,
    bucket: str = "survey-gps",
    client: httpx.Client | None = None,
) -> tuple[bytes, bool]:
    """Descarga el archivo GPX una sola vez por corrida y lo reutiliza entre tramos."""
    cache_root = Path(cache_dir)
    cache_root.mkdir(parents=True, exist_ok=True)
    cached_gps = _gps_cache_file_path(cache_root, run_id)
    if cached_gps.is_file() and cached_gps.stat().st_size > 0:
        return cached_gps.read_bytes(), True

    data = download_storage_bytes(
        supabase_url=supabase_url,
        service_role_key=service_role_key,
        bucket=bucket,
        storage_path=storage_path,
        client=client,
    )
    tmp_gps = cache_root / f"{run_id}.gpx.part"
    tmp_gps.write_bytes(data)
    tmp_gps.replace(cached_gps)
    return data, False


def save_local_frame(
    cache_dir: str | Path,
    run_id: str,
    timestamp_ms: int,
    jpeg_bytes: bytes,
) -> Path:
    """Guarda un fotograma extraído únicamente en caché local del worker."""
    frame_dir = Path(cache_dir) / "frames" / run_id
    frame_dir.mkdir(parents=True, exist_ok=True)
    frame_path = frame_dir / f"frame_{timestamp_ms:010d}.jpg"
    frame_path.write_bytes(jpeg_bytes)
    return frame_path


def cleanup_video_cache(
    cache_dir: str | Path,
    *,
    sha256: str | None = None,
    video_id: str | None = None,
    run_id: str | None = None,
    remove_local_frames: bool = False,
) -> int:
    """Elimina video cacheado, GPX de la corrida y temporales `.part` al terminar o cancelar."""
    cache_root = Path(cache_dir)
    if not cache_root.exists():
        return 0

    removed = 0
    if sha256 and video_id:
        target = _cache_file_path(cache_root, video_id, sha256)
        if target.exists():
            target.unlink(missing_ok=True)
            removed += 1

    if video_id:
        for part in cache_root.glob(f"{video_id}.*.part"):
            part.unlink(missing_ok=True)
            removed += 1

    if run_id:
        gpx_targets = (
            _gps_cache_file_path(cache_root, run_id),
            cache_root / f"{run_id}.gpx.part",
        )
        for gpx_file in gpx_targets:
            if gpx_file.exists():
                gpx_file.unlink(missing_ok=True)
                removed += 1
        if remove_local_frames:
            frame_dir = cache_root / "frames" / run_id
            if frame_dir.exists():
                shutil.rmtree(frame_dir, ignore_errors=True)
                removed += 1

    return removed


def wait_with_abort(seconds: float, is_aborted: Callable[[], bool]) -> bool:
    """Espera fraccionada para reaccionar rápido a cancelaciones sin polling pesado."""
    if seconds <= 0:
        return not is_aborted()
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if is_aborted():
            return False
        time.sleep(min(0.2, max(0.0, deadline - time.monotonic())))
    return not is_aborted()


def sha256_bytes(data: bytes) -> str:
    """Calcula SHA-256 hexadecimal de un bloque de bytes en memoria (p.ej. JPEG)."""
    return hashlib.sha256(data).hexdigest()


def upload_evidence_frame(
    *,
    supabase_url: str,
    service_role_key: str,
    storage_path: str,
    jpeg_bytes: bytes,
    bucket: str = "survey-frames",
    client: httpx.Client | None = None,
) -> str:
    """Sube únicamente fotogramas con evidencia (Hito 1.4+) usando service_role."""
    clean_base = supabase_url.rstrip("/")
    clean_path = storage_path.lstrip("/")
    url = f"{clean_base}/storage/v1/object/{bucket}/{clean_path}"
    headers = {
        "Authorization": f"Bearer {service_role_key}",
        "apikey": service_role_key,
        "Content-Type": "image/jpeg",
        "x-upsert": "true",
    }
    own_client = client is None
    http_client = client or httpx.Client(timeout=httpx.Timeout(20.0, read=60.0))
    try:
        response = http_client.post(url, headers=headers, content=jpeg_bytes)
        if response.status_code in (400, 404):
            raise NonRecoverableStorageError(
                f"Bucket o ruta inválida en Storage ({bucket}/{clean_path}): "
                f"HTTP {response.status_code}"
            )
        response.raise_for_status()
        return clean_path
    finally:
        if own_client:
            http_client.close()


def upload_derivative_video(
    *,
    supabase_url: str,
    service_role_key: str,
    storage_path: str,
    file_path: Path,
    bucket: str = "survey-derivatives",
    client: httpx.Client | None = None,
) -> str:
    """Sube un video derivado MP4 por streaming al bucket privado usando service_role."""
    clean_base = supabase_url.rstrip("/")
    clean_path = storage_path.lstrip("/")
    url = f"{clean_base}/storage/v1/object/{bucket}/{clean_path}"
    size_bytes = file_path.stat().st_size
    headers = {
        "Authorization": f"Bearer {service_role_key}",
        "apikey": service_role_key,
        "Content-Type": "video/mp4",
        "Content-Length": str(size_bytes),
        "x-upsert": "true",
    }

    def _stream_chunks() -> Iterator[bytes]:
        with file_path.open("rb") as fh:
            yield from iter(lambda: fh.read(1024 * 1024), b"")

    own_client = client is None
    http_client = client or httpx.Client(timeout=httpx.Timeout(30.0, write=300.0, read=120.0))
    try:
        response = http_client.post(url, headers=headers, content=_stream_chunks())
        if response.status_code in (400, 404):
            raise NonRecoverableStorageError(
                f"Bucket o ruta inválida en Storage ({bucket}/{clean_path}): "
                f"HTTP {response.status_code}"
            )
        response.raise_for_status()
        return clean_path
    finally:
        if own_client:
            http_client.close()
