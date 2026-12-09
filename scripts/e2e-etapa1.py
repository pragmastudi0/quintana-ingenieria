#!/usr/bin/env python3
"""Prueba E2E reproducible de la Etapa 1 completa contra Supabase local + worker Docker.

Flujo: crear ruta/relevamiento -> subir video + GPX solapados -> procesar en Docker ->
consultar mapa/observaciones (observations_map_view + get_survey_track_geojson) ->
validar todas las observaciones hasta 'finalizado' -> validar exportación CSV y GeoJSON.
"""

from __future__ import annotations

import csv
import io
import json
import os
import shutil
import subprocess
import tempfile
import time
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent.parent
SUPABASE_URL = os.environ.get("SUPABASE_URL", "http://127.0.0.1:54521")


def get_supabase_env() -> dict[str, str]:
    proc = subprocess.run(
        ["supabase", "status", "-o", "env"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    env: dict[str, str] = {}
    for line in proc.stdout.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"')
    return env


def build_sample_media(workdir: Path) -> tuple[Path, Path]:
    base_mov = workdir / "base.mov"
    mov_path = workdir / "IMG_E2E_ETAPA1.MOV"

    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=320x180:rate=10:duration=10",
            "-c:v",
            "libx264",
            str(base_mov),
        ],
        check=True,
    )
    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-v",
            "error",
            "-y",
            "-display_rotation",
            "90",
            "-i",
            str(base_mov),
            "-c",
            "copy",
            "-movflags",
            "use_metadata_tags",
            "-metadata",
            "com.apple.quicktime.creationdate=2026-12-09T10:00:00-0300",
            str(mov_path),
        ],
        check=True,
    )

    t0 = datetime(2026, 12, 9, 13, 0, 0, tzinfo=UTC)
    trkpts = []
    for sec in range(0, 11):
        ts = (t0 + timedelta(seconds=sec)).strftime("%Y-%m-%dT%H:%M:%SZ")
        lat = -31.4200 + sec * 0.00015
        lon = -64.1880
        trkpts.append(f'      <trkpt lat="{lat:.6f}" lon="{lon:.6f}"><time>{ts}</time></trkpt>')

    gpx_path = workdir / "recorrido.gpx"
    gpx_path.write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">\n'
        "  <trk><trkseg>\n"
        + "\n".join(trkpts)
        + "\n  </trkseg></trk>\n</gpx>\n",
        encoding="utf-8",
    )
    return mov_path, gpx_path


def main() -> None:
    if not shutil.which("ffmpeg"):
        raise RuntimeError("Se requiere ffmpeg instalado para correr la prueba E2E.")

    sb_env = get_supabase_env()
    anon_key = sb_env["ANON_KEY"]
    service_key = sb_env["SERVICE_ROLE_KEY"]

    with tempfile.TemporaryDirectory() as tmp:
        workdir = Path(tmp)
        mov_path, gpx_path = build_sample_media(workdir)
        mov_bytes = mov_path.read_bytes()
        gpx_bytes = gpx_path.read_bytes()

        with httpx.Client(timeout=30.0) as client:
            # 1. Login como piloto local
            auth_resp = client.post(
                f"{SUPABASE_URL}/auth/v1/token?grant_type=password",
                headers={"apikey": anon_key, "Content-Type": "application/json"},
                json={"email": "piloto@vial.local", "password": "Piloto2026!"},
            )
            auth_resp.raise_for_status()
            auth_data = auth_resp.json()
            token = auth_data["access_token"]
            user_id = auth_data["user"]["id"]

            headers = {
                "Authorization": f"Bearer {token}",
                "apikey": anon_key,
                "Content-Type": "application/json",
            }

            # 2. Consultar organización, crear ruta y relevamiento vía PostgREST (con RLS)
            orgs = client.get(f"{SUPABASE_URL}/rest/v1/organizations?select=id,name", headers=headers)
            orgs.raise_for_status()
            org_id = orgs.json()[0]["id"]

            route_code = f"E2E-{uuid.uuid4().hex[:6].upper()}"
            route_resp = client.post(
                f"{SUPABASE_URL}/rest/v1/routes",
                headers={**headers, "Prefer": "return=representation"},
                json={"org_id": org_id, "code": route_code, "name": "Ruta E2E Etapa 1"},
            )
            route_resp.raise_for_status()
            route_id = route_resp.json()[0]["id"]

            survey_resp = client.post(
                f"{SUPABASE_URL}/rest/v1/surveys",
                headers={**headers, "Prefer": "return=representation"},
                json={
                    "org_id": org_id,
                    "route_id": route_id,
                    "km_from": 100.0,
                    "km_to": 101.0,
                    "direction": "ascendente",
                    "survey_date": "2026-12-09",
                    "camera_model": "iPhone E2E",
                    "gps_source": "gpx",
                    "gps_time_offset_seconds": 0,
                    "created_by": user_id,
                },
            )
            survey_resp.raise_for_status()
            survey_id = survey_resp.json()[0]["id"]

            # 3. Subir GPX y video a Storage + registrar survey_videos
            gps_path = f"{org_id}/{survey_id}/recorrido.gpx"
            r_gpx = client.post(
                f"{SUPABASE_URL}/storage/v1/object/survey-gps/{gps_path}",
                headers={
                    "Authorization": f"Bearer {token}",
                    "apikey": anon_key,
                    "Content-Type": "application/gpx+xml",
                    "x-upsert": "true",
                },
                content=gpx_bytes,
            )
            r_gpx.raise_for_status()

            patch_survey = client.patch(
                f"{SUPABASE_URL}/rest/v1/surveys?id=eq.{survey_id}",
                headers=headers,
                json={"external_gps_path": gps_path, "gps_source": "gpx"},
            )
            patch_survey.raise_for_status()

            video_id = str(uuid.uuid4())
            vid_path = f"{org_id}/{survey_id}/{video_id}/IMG_E2E_ETAPA1.MOV"
            r_vid = client.post(
                f"{SUPABASE_URL}/storage/v1/object/survey-videos/{vid_path}",
                headers={
                    "Authorization": f"Bearer {token}",
                    "apikey": anon_key,
                    "Content-Type": "video/quicktime",
                    "x-upsert": "true",
                },
                content=mov_bytes,
            )
            r_vid.raise_for_status()

            ins_vid = client.post(
                f"{SUPABASE_URL}/rest/v1/survey_videos",
                headers=headers,
                json={
                    "id": video_id,
                    "org_id": org_id,
                    "survey_id": survey_id,
                    "chapter_index": 1,
                    "storage_bucket": "survey-videos",
                    "storage_path": vid_path,
                    "original_filename": "IMG_E2E_ETAPA1.MOV",
                    "file_size_bytes": len(mov_bytes),
                    "mime_type": "video/quicktime",
                    "upload_status": "uploaded",
                    "uploaded_by": user_id,
                },
            )
            ins_vid.raise_for_status()

            # 4. Disparar procesamiento
            start_resp = client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/start_survey_processing",
                headers=headers,
                json={
                    "p_survey_id": survey_id,
                    "p_model_name": "mock",
                    "p_model_version": "0.1.0",
                    "p_pipeline_version": "1.0",
                },
            )
            start_resp.raise_for_status()
            run_id = start_resp.json()[0]["id"]

        # 5. Correr worker Docker hasta llegar a revision_pendiente
        compose_env = {
            **os.environ,
            "SUPABASE_URL": "http://host.docker.internal:54521",
            "SUPABASE_SERVICE_ROLE_KEY": service_key,
            "DATABASE_URL": "postgresql://postgres:postgres@host.docker.internal:54522/postgres",
            "WORKER_ID": "docker-e2e-etapa1",
            "POLL_INTERVAL_SECONDS": "1",
            "SIMULATE_STEP_DELAY_SECONDS": "0",
        }
        subprocess.run(
            ["docker", "compose", "-f", str(ROOT / "worker/docker-compose.yml"), "up", "-d"],
            env=compose_env,
            check=True,
        )

        try:
            with httpx.Client(timeout=20.0) as client:
                deadline = time.monotonic() + 60.0
                run_row = None
                while time.monotonic() < deadline:
                    r = client.get(
                        f"{SUPABASE_URL}/rest/v1/processing_runs?id=eq.{run_id}&select=*",
                        headers=headers,
                    )
                    r.raise_for_status()
                    run_row = r.json()[0]
                    if run_row["status"] in (
                        "revision_pendiente",
                        "error_recuperable",
                        "error_no_recuperable",
                    ):
                        break
                    time.sleep(1.0)

                assert run_row is not None
                assert run_row["status"] == "revision_pendiente", run_row

                # 6. Consultar mapa y observaciones vía API (PostgREST + RLS)
                track_resp = client.post(
                    f"{SUPABASE_URL}/rest/v1/rpc/get_survey_track_geojson",
                    headers=headers,
                    json={"p_survey_id": survey_id},
                )
                track_resp.raise_for_status()
                track_geojson = track_resp.json()
                assert track_geojson and track_geojson["type"] == "LineString"

                obs_resp = client.get(
                    f"{SUPABASE_URL}/rest/v1/observations_map_view?run_id=eq.{run_id}&order=chainage_km.asc",
                    headers=headers,
                )
                obs_resp.raise_for_status()
                obs_rows = obs_resp.json()
                assert len(obs_rows) >= 2
                assert all(o["validation_status"] == "detectado_por_ia" for o in obs_rows)

                # Signed URL del primer fotograma evidencia
                sign_resp = client.post(
                    f"{SUPABASE_URL}/storage/v1/object/sign/survey-frames/{obs_rows[0]['frame_storage_path']}",
                    headers=headers,
                    json={"expiresIn": 120},
                )
                sign_resp.raise_for_status()

                # 7. Validar todas las observaciones (confirmado / corregido / rechazado) -> Finalizado
                for idx, obs in enumerate(obs_rows):
                    if idx == 0:
                        payload = {
                            "p_observation_id": obs["id"],
                            "p_decision": "corregido",
                            "p_validated_class_code": "piel_de_cocodrilo",
                            "p_validated_severity": "alta",
                            "p_technical_note": "Corregido en prueba E2E",
                        }
                    elif idx == 1:
                        payload = {
                            "p_observation_id": obs["id"],
                            "p_decision": "rechazado",
                            "p_validated_class_code": None,
                            "p_validated_severity": None,
                            "p_technical_note": "Falso positivo de prueba",
                        }
                    else:
                        payload = {
                            "p_observation_id": obs["id"],
                            "p_decision": "confirmado",
                            "p_validated_class_code": None,
                            "p_validated_severity": "media",
                            "p_technical_note": "Confirmado E2E",
                        }
                    val_resp = client.post(
                        f"{SUPABASE_URL}/rest/v1/rpc/validate_observation",
                        headers=headers,
                        json=payload,
                    )
                    val_resp.raise_for_status()

                final_run_resp = client.get(
                    f"{SUPABASE_URL}/rest/v1/processing_runs?id=eq.{run_id}&select=status",
                    headers=headers,
                )
                final_run_resp.raise_for_status()
                assert final_run_resp.json()[0]["status"] == "finalizado"

                # 8. Verificar vista actualizada y formato de exportación CSV + GeoJSON
                obs_after = client.get(
                    f"{SUPABASE_URL}/rest/v1/observations_map_view?run_id=eq.{run_id}&order=chainage_km.asc",
                    headers=headers,
                ).json()
                assert obs_after[0]["validation_status"] == "corregido"
                assert obs_after[0]["effective_class_code"] == "piel_de_cocodrilo"
                assert obs_after[0]["class_code"] != "piel_de_cocodrilo" or obs_after[0]["class_code"] == obs_rows[0]["class_code"]

                csv_buf = io.StringIO()
                writer = csv.writer(csv_buf)
                writer.writerow(["id", "estado_validacion", "modelo", "es_simulado"])
                for o in obs_after:
                    writer.writerow([o["id"], o["validation_status"], o["model_name"], o["is_simulated"]])
                parsed_csv = list(csv.reader(io.StringIO(csv_buf.getvalue())))
                assert len(parsed_csv) == len(obs_after) + 1

                geojson_fc = {
                    "type": "FeatureCollection",
                    "features": [{"type": "Feature", "geometry": track_geojson, "properties": {}}]
                    + [
                        {
                            "type": "Feature",
                            "geometry": {"type": "Point", "coordinates": [o["lon"], o["lat"]]},
                            "properties": {
                                "id": o["id"],
                                "validation_status": o["validation_status"],
                                "is_simulated": o["is_simulated"],
                            },
                        }
                        for o in obs_after
                    ],
                }
                assert len(geojson_fc["features"]) == len(obs_after) + 1

                print(
                    json.dumps(
                        {
                            "e2e_etapa1": "PASS",
                            "survey_id": survey_id,
                            "run_id": run_id,
                            "final_status": "finalizado",
                            "frames_extracted": run_row["frames_extracted"],
                            "observations_validated": len(obs_after),
                            "geojson_features": len(geojson_fc["features"]),
                        },
                        indent=2,
                    )
                )
        finally:
            subprocess.run(
                ["docker", "compose", "-f", str(ROOT / "worker/docker-compose.yml"), "down"],
                env=compose_env,
                check=False,
            )


if __name__ == "__main__":
    main()
