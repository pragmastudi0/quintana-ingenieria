#!/usr/bin/env python3
"""Prueba E2E real de Mojones de Referencia + Video Rotulado 1080p H.264.

Usa el video real del usuario (/Users/gaspar/Downloads/RP3404-1-km.mp4, ~1.5 GB, sin creation_time)
y su GPX (/Users/gaspar/Downloads/RP3404-1.gpx) contra Supabase local + worker Docker.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import subprocess
import tempfile
import time
import uuid
from datetime import timedelta
from pathlib import Path
from urllib.parse import urljoin

import httpx
import psycopg

from vial_worker.chainage import (
    GpxTrackIndex,
    MilestoneInput,
    calibrate_chainage,
    evaluate_chainage_at_timestamp,
)
from vial_worker.gps import parse_gpx

ROOT = Path(__file__).resolve().parent.parent
SUPABASE_URL = "http://127.0.0.1:54521"
DB_URL = "postgresql://postgres:postgres@127.0.0.1:54522/postgres"

DEFAULT_VIDEO_PATH = Path("/Users/gaspar/Downloads/RP3404-1-km.mp4")
DEFAULT_GPX_PATH = Path("/Users/gaspar/Downloads/RP3404-1.gpx")
DEFAULT_PREVIEW_DIR = Path(
    "/Users/gaspar/.gemini/antigravity/brain/a670ec80-15a6-4626-9d18-c4d27250743b/labeled_video_preview"
)


def get_supabase_env() -> dict[str, str]:
    out = subprocess.check_output(["supabase", "status", "-o", "env"], cwd=ROOT, text=True)
    env: dict[str, str] = {}
    for line in out.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"')
    return env


def stream_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(8 * 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def probe_video_meta(video_path: Path) -> dict[str, object]:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration,size:format_tags=creation_time:stream=width,height",
            "-of",
            "json",
            str(video_path),
        ],
        text=True,
    )
    data = json.loads(out)
    fmt = data.get("format", {})
    streams = data.get("streams", [])
    vid_stream = next((s for s in streams if "width" in s), {})
    tags = fmt.get("tags") or {}
    return {
        "duration": float(fmt.get("duration", 0.0)),
        "size": int(fmt.get("size", video_path.stat().st_size)),
        "width": int(vid_stream.get("width", 1920)),
        "height": int(vid_stream.get("height", 1080)),
        "creation_time": tags.get("creation_time"),
    }


def upload_tus_streaming(
    client: httpx.Client,
    *,
    bucket: str,
    object_path: str,
    file_path: Path,
    token: str,
    anon_key: str,
    chunk_bytes: int = 6 * 1024 * 1024,
) -> None:
    file_size = file_path.stat().st_size
    meta_parts = {
        "bucketName": bucket,
        "objectName": object_path,
        "contentType": "video/mp4",
        "cacheControl": "3600",
    }
    encoded_meta = ",".join(
        f"{k} {base64.b64encode(v.encode('utf-8')).decode('ascii')}"
        for k, v in meta_parts.items()
    )

    create_resp = client.post(
        f"{SUPABASE_URL}/storage/v1/upload/resumable",
        headers={
            "Authorization": f"Bearer {token}",
            "apikey": anon_key,
            "Tus-Resumable": "1.0.0",
            "Upload-Length": str(file_size),
            "Upload-Metadata": encoded_meta,
            "x-upsert": "true",
        },
        timeout=60.0,
    )
    create_resp.raise_for_status()
    location = create_resp.headers["Location"]
    upload_url = urljoin(f"{SUPABASE_URL}/storage/v1/upload/resumable", location)

    offset = 0
    with file_path.open("rb") as f:
        while offset < file_size:
            chunk = f.read(chunk_bytes)
            if not chunk:
                break
            patch_resp = client.patch(
                upload_url,
                headers={
                    "Authorization": f"Bearer {token}",
                    "apikey": anon_key,
                    "Tus-Resumable": "1.0.0",
                    "Upload-Offset": str(offset),
                    "Content-Type": "application/offset+octet-stream",
                },
                content=chunk,
                timeout=120.0,
            )
            patch_resp.raise_for_status()
            offset = int(patch_resp.headers.get("Upload-Offset", offset + len(chunk)))


def extract_jpeg_snapshot(video_path: Path, time_sec: float, out_path: Path) -> str:
    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-v",
            "error",
            "-y",
            "-ss",
            f"{time_sec:.2f}",
            "-i",
            str(video_path),
            "-frames:v",
            "1",
            "-q:v",
            "2",
            str(out_path),
        ],
        check=True,
    )
    return stream_sha256(out_path)


def main() -> None:
    video_path = Path(os.environ.get("REAL_VIDEO_PATH", DEFAULT_VIDEO_PATH))
    gpx_path = Path(os.environ.get("REAL_GPX_PATH", DEFAULT_GPX_PATH))
    preview_dir = Path(os.environ.get("PREVIEW_OUTPUT_DIR", DEFAULT_PREVIEW_DIR))

    if not video_path.exists():
        raise FileNotFoundError(f"Falta el video real: {video_path}")
    if not gpx_path.exists():
        raise FileNotFoundError(f"Falta el GPX real: {gpx_path}")

    sb_env = get_supabase_env()
    anon_key = sb_env["ANON_KEY"]
    service_key = sb_env["SERVICE_ROLE_KEY"]

    # Asegurar entorno limpio de worker antes de empezar
    subprocess.run(
        ["docker", "compose", "-f", str(ROOT / "worker/docker-compose.yml"), "down"],
        env={**os.environ, "SUPABASE_SERVICE_ROLE_KEY": service_key},
        capture_output=True,
        check=False,
    )

    video_meta = probe_video_meta(video_path)
    assert video_meta["creation_time"] is None, "Se esperaba video sin creation_time (sync supuesta -> C)"
    original_sha256 = stream_sha256(video_path)
    gpx_bytes = gpx_path.read_bytes()
    gpx_points = parse_gpx(gpx_bytes)
    track_index = GpxTrackIndex(gpx_points)
    gpx_start_utc = gpx_points[0].timestamp_utc

    print(
        f"Video inspeccionado: {video_path.name} ({video_meta['width']}x{video_meta['height']}, "
        f"{video_meta['duration']:.2f}s, {video_meta['size']} bytes, sin creation_time -> sync supuesta C)"
    )
    print(f"Original SHA-256: {original_sha256}")

    # Puntos realistas sobre RP3404-1.gpx: tA = 60 s (~185.1 m), tB = 300 s (~2782.7 m)
    t_a_sec = 60.0
    t_b_sec = 300.0
    sampled_a = track_index.sample_at_time(gpx_start_utc + timedelta(seconds=t_a_sec))
    sampled_b = track_index.sample_at_time(gpx_start_utc + timedelta(seconds=t_b_sec))
    assert sampled_a is not None and sampled_b is not None
    d_a_m, lat_a, lon_a, _ = sampled_a
    d_b_m, lat_b, lon_b, _ = sampled_b
    km_a = 12.200
    km_b = 14.800
    cal_result = calibrate_chainage(
        track_index,
        [
            MilestoneInput(
                slot="A",
                km=km_a,
                method="video_time",
                video_time_seconds=t_a_sec,
            ),
            MilestoneInput(
                slot="B",
                km=km_b,
                method="video_time",
                video_time_seconds=t_b_sec,
            ),
        ],
        direction="ascendente",
        effective_video_start_utc=gpx_start_utc,
        gps_time_offset_seconds=0.0,
        sync_assumed_start=True,
    )
    expected_f = cal_result.correction_factor
    print(
        f"Mojones seleccionados: A(t={t_a_sec}s, d={d_a_m:.1f}m, km={km_a}) y "
        f"B(t={t_b_sec}s, d={d_b_m:.1f}m, km={km_b}) -> f esperado = {expected_f:.5f}"
    )

    preview_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp:
        wd = Path(tmp)
        snap_a_path = wd / "snap_a.jpg"
        snap_b_path = wd / "snap_b.jpg"
        snap_a_sha = extract_jpeg_snapshot(video_path, t_a_sec, snap_a_path)
        snap_b_sha = extract_jpeg_snapshot(video_path, t_b_sec, snap_b_path)

        with httpx.Client(timeout=60.0) as client:
            auth = client.post(
                f"{SUPABASE_URL}/auth/v1/token?grant_type=password",
                headers={"apikey": anon_key, "Content-Type": "application/json"},
                json={"email": "piloto@vial.local", "password": "Piloto2026!"},
            )
            auth.raise_for_status()
            auth_data = auth.json()
            token = auth_data["access_token"]
            user_id = auth_data["user"]["id"]
            headers = {
                "Authorization": f"Bearer {token}",
                "apikey": anon_key,
                "Content-Type": "application/json",
            }

            org_id = client.get(
                f"{SUPABASE_URL}/rest/v1/organizations?select=id", headers=headers
            ).json()[0]["id"]

            route = client.post(
                f"{SUPABASE_URL}/rest/v1/routes",
                headers={**headers, "Prefer": "return=representation"},
                json={
                    "org_id": org_id,
                    "code": f"RP34-REAL-{uuid.uuid4().hex[:5]}",
                    "name": "Ruta Provincial 34 (Video Real E2E)",
                },
            ).json()[0]

            survey = client.post(
                f"{SUPABASE_URL}/rest/v1/surveys",
                headers={**headers, "Prefer": "return=representation"},
                json={
                    "org_id": org_id,
                    "route_id": route["id"],
                    "direction": "ascendente",
                    "survey_date": "2025-05-27",
                    "camera_model": "iPhone (sin creation_time)",
                    "gps_source": "gpx",
                    "gps_time_offset_seconds": 0,
                    "created_by": user_id,
                },
            ).json()[0]

            video_id = str(uuid.uuid4())
            video_storage_path = f"{org_id}/{survey['id']}/{video_id}/{video_path.name}"
            client.post(
                f"{SUPABASE_URL}/rest/v1/survey_videos",
                headers=headers,
                json={
                    "id": video_id,
                    "org_id": org_id,
                    "survey_id": survey["id"],
                    "chapter_index": 1,
                    "storage_bucket": "survey-videos",
                    "storage_path": video_storage_path,
                    "original_filename": video_path.name,
                    "file_size_bytes": video_meta["size"],
                    "mime_type": "video/mp4",
                    "duration_seconds": video_meta["duration"],
                    "width": video_meta["width"],
                    "height": video_meta["height"],
                    "upload_status": "uploading",
                    "uploaded_by": user_id,
                },
            ).raise_for_status()

            t0_up = time.monotonic()
            upload_tus_streaming(
                client,
                bucket="survey-videos",
                object_path=video_storage_path,
                file_path=video_path,
                token=token,
                anon_key=anon_key,
            )
            print(f"Video real subido por TUS streaming en {time.monotonic() - t0_up:.1f} s")

            client.patch(
                f"{SUPABASE_URL}/rest/v1/survey_videos?id=eq.{video_id}",
                headers=headers,
                json={"upload_status": "uploaded"},
            ).raise_for_status()

            gpx_storage_path = f"{org_id}/{survey['id']}/{gpx_path.name}"
            client.post(
                f"{SUPABASE_URL}/storage/v1/object/survey-gps/{gpx_storage_path}",
                headers={
                    "Authorization": f"Bearer {token}",
                    "apikey": anon_key,
                    "Content-Type": "application/gpx+xml",
                    "x-upsert": "true",
                },
                content=gpx_bytes,
            ).raise_for_status()

            client.patch(
                f"{SUPABASE_URL}/rest/v1/surveys?id=eq.{survey['id']}",
                headers=headers,
                json={"external_gps_path": gpx_storage_path, "gps_source": "gpx"},
            ).raise_for_status()

            snap_a_storage = f"{org_id}/{survey['id']}/milestones/cal-e2e-A.jpg"
            snap_b_storage = f"{org_id}/{survey['id']}/milestones/cal-e2e-B.jpg"
            for sp, sbytes in [
                (snap_a_storage, snap_a_path.read_bytes()),
                (snap_b_storage, snap_b_path.read_bytes()),
            ]:
                client.post(
                    f"{SUPABASE_URL}/storage/v1/object/survey-frames/{sp}",
                    headers={
                        "Authorization": f"Bearer {token}",
                        "apikey": anon_key,
                        "Content-Type": "image/jpeg",
                        "x-upsert": "true",
                    },
                    content=sbytes,
                ).raise_for_status()

            cal_resp = client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/save_survey_chainage_calibration",
                headers=headers,
                json={
                    "p_survey_id": survey["id"],
                    "p_direction": "ascendente",
                    "p_milestones": [
                        {
                            "slot": "A",
                            "km": km_a,
                            "method": "video_time",
                            "video_time_seconds": t_a_sec,
                            "ahead_offset_meters": 0.0,
                            "lat": lat_a,
                            "lon": lon_a,
                            "track_distance_m": round(d_a_m, 2),
                            "snapshot_storage_path": snap_a_storage,
                            "snapshot_sha256": snap_a_sha,
                        },
                        {
                            "slot": "B",
                            "km": km_b,
                            "method": "video_time",
                            "video_time_seconds": t_b_sec,
                            "ahead_offset_meters": 0.0,
                            "lat": lat_b,
                            "lon": lon_b,
                            "track_distance_m": round(d_b_m, 2),
                            "snapshot_storage_path": snap_b_storage,
                            "snapshot_sha256": snap_b_sha,
                        },
                    ],
                    "p_correction_factor": round(expected_f, 6),
                    "p_gps_time_offset_seconds": 0.0,
                    "p_sync_assumed_start": True,
                    "p_video_id": video_id,
                    "p_enqueue_recalculate": False,
                },
            )
            cal_resp.raise_for_status()
            cal_v1 = cal_resp.json()
            print(f"Calibración v1 guardada: {cal_v1['id']} (version={cal_v1['version']})")

            runs = client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/start_survey_processing",
                headers=headers,
                json={
                    "p_survey_id": survey["id"],
                    "p_model_name": "mock",
                    "p_model_version": "0.1.0",
                    "p_pipeline_version": "1.0",
                },
            )
            runs.raise_for_status()
            run_id = runs.json()[0]["id"]
            print(f"Corrida encolada: {run_id}")

        # Levantar worker Docker y esperar todos los trabajos de la corrida (incluye render_labeled_video)
        subprocess.run(
            ["docker", "compose", "-f", str(ROOT / "worker/docker-compose.yml"), "up", "-d"],
            env={**os.environ, "SUPABASE_SERVICE_ROLE_KEY": service_key},
            check=True,
        )

        try:
            deadline = time.monotonic() + 900.0
            while time.monotonic() < deadline:
                with psycopg.connect(DB_URL) as conn, conn.cursor() as cur:
                    cur.execute(
                        "select status from public.processing_runs where id = %s",
                        (run_id,),
                    )
                    run_status = cur.fetchone()[0]
                    cur.execute(
                        """
                        select job_type, status, count(*)
                        from public.processing_jobs
                        where run_id = %s
                        group by job_type, status
                        order by job_type, status
                        """,
                        (run_id,),
                    )
                    job_rows = cur.fetchall()
                pending_render = any(
                    jt == "render_labeled_video" and st in ("queued", "running")
                    for jt, st, _ in job_rows
                )
                failed = [r for r in job_rows if r[1] == "failed"]
                if failed:
                    raise RuntimeError(f"Trabajo fallido en corrida {run_id}: {job_rows}")
                if run_status in ("revision_pendiente", "finalizado") and not pending_render:
                    print(f"Corrida completada ({run_status}): {job_rows}")
                    break
                time.sleep(3.0)
            else:
                raise TimeoutError("Timeout esperando worker Docker para video real RP3404-1.")

            # Verificaciones SQL reales post-v1
            with psycopg.connect(DB_URL) as conn, conn.cursor() as cur:
                cur.execute(
                    "select sha256 from public.survey_videos where id = %s",
                    (video_id,),
                )
                db_orig_sha = cur.fetchone()[0]
                assert db_orig_sha == original_sha256, "El SHA-256 original debe coincidir exactamente."

                cur.execute(
                    """
                    select id, derivative_type, storage_path, source_sha256, sha256,
                           file_size_bytes, width, height, duration_seconds, crf, encoding_ms
                    from public.video_derivatives
                    where run_id = %s
                    """,
                    (run_id,),
                )
                deriv_row = cur.fetchone()
                assert deriv_row is not None, "Debe existir fila en video_derivatives"
                (
                    deriv_id,
                    deriv_type,
                    deriv_storage_path,
                    deriv_source_sha,
                    deriv_sha,
                    deriv_size,
                    deriv_w,
                    deriv_h,
                    deriv_dur,
                    deriv_crf,
                    deriv_ms,
                ) = deriv_row
                assert deriv_source_sha == original_sha256
                assert deriv_sha != original_sha256
                assert deriv_w == 1920 and deriv_h == 1080 and deriv_crf == 22

                cur.execute(
                    """
                    select count(*), min(chainage_km), max(chainage_km),
                           array_agg(distinct position_confidence)
                    from public.video_frames
                    where run_id = %s
                    """,
                    (run_id,),
                )
                vf_count, vf_min_km, vf_max_km, vf_confs = cur.fetchone()
                assert vf_count > 50, f"Pocas capturas extraídas: {vf_count}"
                assert set(vf_confs) <= {"C", "none"} and "C" in vf_confs, (
                    f"Confianza esperada solo C (o none en huecos GPS) por sync supuesta, obtuvo {vf_confs}"
                )

                cur.execute(
                    """
                    select count(*), min(confidence), max(confidence)
                    from public.observations
                    where run_id = %s
                    """,
                    (run_id,),
                )
                obs_count_before, obs_min_conf, obs_max_conf = cur.fetchone()

                cur.execute(
                    "select count(*) from public.frame_chainage_versions where calibration_id = %s",
                    (cal_v1["id"],),
                )
                fcv_v1_count = cur.fetchone()[0]
                assert fcv_v1_count == vf_count

            # Probar versionado (v2) recalculando progresivas sin tocar observations ni borrar v1
            with httpx.Client(timeout=30.0) as client:
                auth2 = client.post(
                    f"{SUPABASE_URL}/auth/v1/token?grant_type=password",
                    headers={"apikey": anon_key, "Content-Type": "application/json"},
                    json={"email": "piloto@vial.local", "password": "Piloto2026!"},
                )
                token2 = auth2.json()["access_token"]
                headers2 = {
                    "Authorization": f"Bearer {token2}",
                    "apikey": anon_key,
                    "Content-Type": "application/json",
                }
                cal_v2_resp = client.post(
                    f"{SUPABASE_URL}/rest/v1/rpc/save_survey_chainage_calibration",
                    headers=headers2,
                    json={
                        "p_survey_id": survey["id"],
                        "p_direction": "ascendente",
                        "p_milestones": [
                            {
                                "slot": "A",
                                "km": km_a + 10.0,
                                "method": "video_time",
                                "video_time_seconds": t_a_sec,
                                "ahead_offset_meters": 0.0,
                                "lat": lat_a,
                                "lon": lon_a,
                                "track_distance_m": round(d_a_m, 2),
                            },
                            {
                                "slot": "B",
                                "km": km_b + 10.0,
                                "method": "video_time",
                                "video_time_seconds": t_b_sec,
                                "ahead_offset_meters": 0.0,
                                "lat": lat_b,
                                "lon": lon_b,
                                "track_distance_m": round(d_b_m, 2),
                            },
                        ],
                        "p_correction_factor": round(expected_f, 6),
                        "p_gps_time_offset_seconds": 0.0,
                        "p_sync_assumed_start": True,
                        "p_video_id": video_id,
                        "p_enqueue_recalculate": True,
                    },
                )
                cal_v2_resp.raise_for_status()
                cal_v2 = cal_v2_resp.json()

            deadline_v2 = time.monotonic() + 60.0
            while time.monotonic() < deadline_v2:
                with psycopg.connect(DB_URL) as conn, conn.cursor() as cur:
                    cur.execute(
                        """
                        select status
                        from public.processing_jobs
                        where run_id = %s and job_type = 'recalculate_chainage'
                        order by created_at desc limit 1
                        """,
                        (run_id,),
                    )
                    row = cur.fetchone()
                    if row and row[0] == "completed":
                        break
                time.sleep(1.5)
            else:
                raise TimeoutError("Timeout esperando recalculate_chainage v2.")

            with psycopg.connect(DB_URL) as conn, conn.cursor() as cur:
                cur.execute(
                    "select version, is_active from public.survey_chainage_calibrations where survey_id = %s order by version",
                    (survey["id"],),
                )
                cal_versions = cur.fetchall()
                assert cal_versions == [(1, False), (2, True)]
                cur.execute(
                    "select min(chainage_km), max(chainage_km) from public.video_frames where run_id = %s",
                    (run_id,),
                )
                vf_v2_min, vf_v2_max = cur.fetchone()
                assert float(vf_v2_min) >= 21.9 and float(vf_v2_min) > float(vf_min_km) + 9.0
                cur.execute(
                    "select count(*) from public.observations where run_id = %s",
                    (run_id,),
                )
                obs_count_after = cur.fetchone()[0]
                assert obs_count_after == obs_count_before

            # Descargar video rotulado (corresponde a v1) y extraer 3 fotogramas
            deriv_local_path = wd / "rotulado.mp4"
            with (
                httpx.stream(
                    "GET",
                    f"{SUPABASE_URL}/storage/v1/object/authenticated/survey-derivatives/{deriv_storage_path}",
                    headers={
                        "Authorization": f"Bearer {service_key}",
                        "apikey": service_key,
                    },
                    timeout=120.0,
                ) as r,
                deriv_local_path.open("wb") as out_f,
            ):
                r.raise_for_status()
                for chunk in r.iter_bytes():
                    out_f.write(chunk)

            downloaded_sha = stream_sha256(deriv_local_path)
            assert downloaded_sha == deriv_sha

            # Calcular momento exacto del cruce KM 14 para capturar el aviso destacado
            km14_t = None
            for sec in range(0, int(video_meta["duration"]) - 2):
                ev = evaluate_chainage_at_timestamp(
                    track_index,
                    cal_result,
                    gpx_start_utc + timedelta(seconds=sec),
                )
                if ev.chainage_km is not None and ev.chainage_km >= 14.0:
                    km14_t = float(sec) + 1.0
                    break
            assert km14_t is not None

            f1 = preview_dir / "frame_1_normal_km12.jpg"
            f2 = preview_dir / "frame_2_banner_km14.jpg"
            f3 = preview_dir / "frame_3_tramo_final.jpg"
            extract_jpeg_snapshot(deriv_local_path, 45.0, f1)
            extract_jpeg_snapshot(deriv_local_path, km14_t, f2)
            extract_jpeg_snapshot(deriv_local_path, 380.0, f3)

            ten_min_est_s = (float(deriv_ms) / 1000.0) * (600.0 / float(video_meta["duration"]))

            summary = {
                "survey_id": survey["id"],
                "run_id": run_id,
                "video_duration_s": round(float(video_meta["duration"]), 2),
                "original_size_bytes": video_meta["size"],
                "original_sha256": original_sha256,
                "derivative_id": str(deriv_id),
                "derivative_type": deriv_type,
                "derivative_size_bytes": deriv_size,
                "derivative_sha256": deriv_sha,
                "derivative_resolution": f"{deriv_w}x{deriv_h}",
                "derivative_crf": deriv_crf,
                "encoding_ms": deriv_ms,
                "encoding_s": round(float(deriv_ms) / 1000.0, 2),
                "projected_10min_encoding_s": round(ten_min_est_s, 1),
                "correction_factor_v1": round(expected_f, 5),
                "frames_extracted": vf_count,
                "v1_chainage_range_km": [float(vf_min_km), float(vf_max_km)],
                "v1_confidences": vf_confs,
                "v2_chainage_range_km": [float(vf_v2_min), float(vf_v2_max)],
                "observations_preserved": obs_count_after,
                "km14_banner_frame_sec": km14_t,
                "preview_frames": [str(f1), str(f2), str(f3)],
            }
            (preview_dir / "e2e_summary.json").write_text(
                json.dumps(summary, indent=2), encoding="utf-8"
            )
            print("\n=== RESUMEN E2E VIDEO REAL RP3404-1 ===")
            print(json.dumps(summary, indent=2))
        finally:
            subprocess.run(
                ["docker", "compose", "-f", str(ROOT / "worker/docker-compose.yml"), "down"],
                env={**os.environ, "SUPABASE_SERVICE_ROLE_KEY": service_key},
                capture_output=True,
                check=False,
            )


if __name__ == "__main__":
    main()
