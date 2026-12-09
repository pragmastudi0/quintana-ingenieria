#!/usr/bin/env python3
"""Prueba E2E reproducible de la Etapa 2 completa contra Supabase local y worker Docker.

Recorre de punta a punta:
1. Ruta con eje GeoJSON y 3 mojones calibrados (confianza B).
2. Tres relevamientos sintéticos en fechas distintas (el 1.º procesado real por worker Docker +
   validado en DB; fechas 2 y 3 con deterioro creciente de pavimento y caída de pintura).
3. Trabajo de demarcación con garantía y verificación de vinculación automática.
4. Línea de tiempo (`get_route_timeline_data`) y antes/después (`find_nearest_frame_for_chainage`).
5. Exportación e importación COCO sin pérdida con split por tramo y evaluación ONNX.
6. Informe defendible en borrador con PDF real generado por `pdf-lib` y marca de agua
   `CONTIENE RESULTADOS SIMULADOS - NO VALIDO COMO EVIDENCIA`, bloqueo de emisión final y
   verificación pública `verify_evidence_hash` como `anon`.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import time
import uuid
import zlib
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import onnx
import psycopg
from onnx import TensorProto, helper

from vial_worker.dataset_tools import (
    export_coco_dataset,
    import_coco_dataset,
    persist_dataset_version,
    persist_model_evaluation,
    split_by_route_segment,
)

ROOT = Path(__file__).resolve().parent.parent
SUPABASE_URL = "http://127.0.0.1:54521"
DB_URL = "postgresql://postgres:postgres@127.0.0.1:54522/postgres"


def get_supabase_env() -> dict[str, str]:
    out = subprocess.check_output(["supabase", "status", "-o", "env"], cwd=ROOT, text=True)
    env: dict[str, str] = {}
    for line in out.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"')
    return env


def build_sample_mov_and_gpx(workdir: Path) -> tuple[Path, Path]:
    base_mov = workdir / "base.mov"
    mov_path = workdir / "etapa2.mov"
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
            "testsrc=size=320x180:rate=10:duration=8",
            "-pix_fmt",
            "yuv420p",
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
            "-i",
            str(base_mov),
            "-c",
            "copy",
            "-movflags",
            "use_metadata_tags",
            "-metadata",
            "com.apple.quicktime.creationdate=2026-01-15T10:00:00-0300",
            str(mov_path),
        ],
        check=True,
    )
    t0 = datetime(2026, 1, 15, 13, 0, 0, tzinfo=UTC)
    trkpts = [
        f'      <trkpt lat="{-31.4200 + s * 0.00025:.6f}" lon="-64.1880">'
        f"<time>{(t0 + timedelta(seconds=s)).strftime('%Y-%m-%dT%H:%M:%SZ')}</time></trkpt>"
        for s in range(9)
    ]
    gpx_path = workdir / "etapa2.gpx"
    gpx_path.write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">\n'
        "  <trk><trkseg>\n"
        + "\n".join(trkpts)
        + "\n  </trkseg></trk>\n</gpx>\n",
        encoding="utf-8",
    )
    return mov_path, gpx_path


def extract_pdf_text(pdf_bytes: bytes) -> str:
    chunks = [pdf_bytes.decode("latin1")]
    idx = 0
    while True:
        s = pdf_bytes.find(b"stream\n", idx)
        if s == -1:
            break
        d_start = s + len(b"stream\n")
        e = pdf_bytes.find(b"\nendstream", d_start)
        if e == -1:
            break
        try:
            inflated = zlib.decompress(pdf_bytes[d_start:e]).decode("latin1")
            chunks.append(inflated)
            import re

            for m in re.finditer(r"<([0-9A-Fa-f]+)>\s*Tj", inflated):
                chunks.append(bytes.fromhex(m.group(1)).decode("latin1"))
        except (zlib.error, ValueError):
            inflated = ""
        idx = e + len(b"\nendstream")
    return "\n".join(chunks)


def main() -> None:
    if not shutil.which("ffmpeg"):
        raise RuntimeError("Se requiere ffmpeg instalado para correr E2E Etapa 2.")

    sb_env = get_supabase_env()
    anon_key = sb_env["ANON_KEY"]
    service_key = sb_env["SERVICE_ROLE_KEY"]

    # Asegurar que no haya otro worker compitiendo antes de lanzar el nuestro
    subprocess.run(
        ["docker", "compose", "-f", str(ROOT / "worker/docker-compose.yml"), "down"],
        env={**os.environ, "SUPABASE_SERVICE_ROLE_KEY": service_key},
        capture_output=True,
        check=False,
    )

    with tempfile.TemporaryDirectory() as tmp:
        wd = Path(tmp)
        mov_path, gpx_path = build_sample_mov_and_gpx(wd)
        mov_bytes = mov_path.read_bytes()
        mov_sha256 = hashlib.sha256(mov_bytes).hexdigest()
        gpx_bytes = gpx_path.read_bytes()

        with httpx.Client(timeout=30.0) as client:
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

            # 1. Crear ruta con eje y 3 mojones calibrados (km 10.0, 10.2, 10.4)
            route = client.post(
                f"{SUPABASE_URL}/rest/v1/routes",
                headers={**headers, "Prefer": "return=representation"},
                json={
                    "org_id": org_id,
                    "code": f"E2-RP34-{uuid.uuid4().hex[:5]}",
                    "name": "Ruta E2E Etapa 2",
                    "off_route_threshold_m": 30.0,
                },
            ).json()[0]
            route_id = route["id"]

            client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/set_route_axis_geojson",
                headers=headers,
                json={
                    "p_route_id": route_id,
                    "p_geojson": {
                        "type": "LineString",
                        "coordinates": [[-64.1880, -31.4210], [-64.1880, -31.4160]],
                    },
                    "p_off_route_threshold_m": 30.0,
                },
            ).raise_for_status()

            for km, lat in ((10.0, -31.4205), (10.2, -31.4188), (10.4, -31.4170)):
                client.post(
                    f"{SUPABASE_URL}/rest/v1/rpc/upsert_route_milestone",
                    headers=headers,
                    json={
                        "p_route_id": route_id,
                        "p_km": km,
                        "p_lon": -64.1880,
                        "p_lat": lat,
                        "p_label": f"Mojon {km}",
                    },
                ).raise_for_status()

            # 2. Crear trabajo de demarcación con garantía cubriendo km 9.5..11.0 en 2026
            work = client.post(
                f"{SUPABASE_URL}/rest/v1/marking_works",
                headers={**headers, "Prefer": "return=representation"},
                json={
                    "org_id": org_id,
                    "route_id": route_id,
                    "direction": "ascendente",
                    "km_from": 9.5,
                    "km_to": 11.0,
                    "marking_type": "borde",
                    "material": "Termoplástico reflectivo E2E",
                    "executed_at": "2026-01-01",
                    "warranty_ends_at": "2027-01-01",
                    "responsible": "Ing. Responsable E2E",
                    "created_by": user_id,
                },
            ).json()[0]

            # 3. Relevamiento 1 (2026-01-15): subida + worker Docker real (LRS + Mock + Pintura)
            s1 = client.post(
                f"{SUPABASE_URL}/rest/v1/surveys",
                headers={**headers, "Prefer": "return=representation"},
                json={
                    "org_id": org_id,
                    "route_id": route_id,
                    "km_from": 10.0,
                    "km_to": 10.4,
                    "direction": "ascendente",
                    "survey_date": "2026-01-15",
                    "camera_model": "iPhone E2E Etapa 2",
                    "gps_source": "gpx",
                    "created_by": user_id,
                },
            ).json()[0]
            s1_id = s1["id"]

            gpx_path_obj = f"{org_id}/{s1_id}/recorrido.gpx"
            client.post(
                f"{SUPABASE_URL}/storage/v1/object/survey-gps/{gpx_path_obj}",
                headers={
                    "Authorization": f"Bearer {token}",
                    "apikey": anon_key,
                    "Content-Type": "application/gpx+xml",
                },
                content=gpx_bytes,
            ).raise_for_status()
            client.patch(
                f"{SUPABASE_URL}/rest/v1/surveys?id=eq.{s1_id}",
                headers=headers,
                json={"external_gps_path": gpx_path_obj},
            ).raise_for_status()

            v1_id = str(uuid.uuid4())
            v1_path = f"{org_id}/{s1_id}/{v1_id}/etapa2.mov"
            client.post(
                f"{SUPABASE_URL}/storage/v1/object/survey-videos/{v1_path}",
                headers={
                    "Authorization": f"Bearer {token}",
                    "apikey": anon_key,
                    "Content-Type": "video/quicktime",
                },
                content=mov_bytes,
            ).raise_for_status()
            client.post(
                f"{SUPABASE_URL}/rest/v1/survey_videos",
                headers=headers,
                json={
                    "id": v1_id,
                    "org_id": org_id,
                    "survey_id": s1_id,
                    "chapter_index": 1,
                    "storage_bucket": "survey-videos",
                    "storage_path": v1_path,
                    "original_filename": "etapa2.mov",
                    "file_size_bytes": len(mov_bytes),
                    "upload_status": "uploaded",
                    "uploaded_by": user_id,
                },
            ).raise_for_status()

            run1_id = client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/start_survey_processing",
                headers=headers,
                json={
                    "p_survey_id": s1_id,
                    "p_model_name": "mock",
                    "p_model_version": "0.1.0",
                    "p_pipeline_version": "1.0",
                },
            ).json()[0]["id"]

        compose_env = {
            **os.environ,
            "SUPABASE_URL": "http://host.docker.internal:54521",
            "SUPABASE_SERVICE_ROLE_KEY": service_key,
            "DATABASE_URL": "postgresql://postgres:postgres@host.docker.internal:54522/postgres",
            "WORKER_ID": "docker-e2e-etapa2",
            "POLL_INTERVAL_SECONDS": "1",
            "SIMULATE_STEP_DELAY_SECONDS": "0",
        }
        subprocess.run(
            ["docker", "compose", "-f", str(ROOT / "worker/docker-compose.yml"), "up", "-d"],
            env=compose_env,
            check=True,
        )
        try:
            deadline = time.monotonic() + 75.0
            while time.monotonic() < deadline:
                with psycopg.connect(DB_URL) as conn:
                    r = conn.execute(
                        "select status from public.processing_runs where id = %s",
                        (run1_id,),
                    ).fetchone()
                    if r and r[0] == "revision_pendiente":
                        break
                time.sleep(1.0)
        finally:
            subprocess.run(
                ["docker", "compose", "-f", str(ROOT / "worker/docker-compose.yml"), "down"],
                env=compose_env,
                check=True,
            )

        with httpx.Client(timeout=30.0) as client:
            # Validar observaciones de s1 -> pasa a finalizado
            obs_s1 = client.get(
                f"{SUPABASE_URL}/rest/v1/observations_map_view?run_id=eq.{run1_id}",
                headers=headers,
            ).json()
            assert len(obs_s1) >= 2
            assert all(o["position_confidence"] == "B" for o in obs_s1)
            for ob in obs_s1:
                client.post(
                    f"{SUPABASE_URL}/rest/v1/rpc/validate_observation",
                    headers=headers,
                    json={
                        "p_observation_id": ob["id"],
                        "p_decision": "confirmado",
                        "p_technical_note": "Validado E2E Etapa 2",
                    },
                ).raise_for_status()

            # Relevamientos 2 y 3 en fechas posteriores para probar línea de tiempo y cruce
            s2_id = client.post(
                f"{SUPABASE_URL}/rest/v1/surveys",
                headers={**headers, "Prefer": "return=representation"},
                json={
                    "org_id": org_id,
                    "route_id": route_id,
                    "km_from": 10.0,
                    "km_to": 10.4,
                    "direction": "ascendente",
                    "survey_date": "2026-03-15",
                    "camera_model": "iPhone E2E F2",
                    "created_by": user_id,
                },
            ).json()[0]["id"]
            s3_id = client.post(
                f"{SUPABASE_URL}/rest/v1/surveys",
                headers={**headers, "Prefer": "return=representation"},
                json={
                    "org_id": org_id,
                    "route_id": route_id,
                    "km_from": 10.0,
                    "km_to": 10.4,
                    "direction": "ascendente",
                    "survey_date": "2026-05-15",
                    "camera_model": "iPhone E2E F3",
                    "created_by": user_id,
                },
            ).json()[0]["id"]

        # Cargar fotogramas/observaciones/pintura de fechas 2 y 3 con deterioro progresivo
        with psycopg.connect(DB_URL) as conn:
            with conn.cursor() as cur:
                for sid, dt_idx, paint_pct in ((s2_id, 2, 65.0), (s3_id, 3, 38.0)):
                    vid, rid, fid = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
                    vid_sha = hashlib.sha256(f"e2e-vid-{sid}".encode()).hexdigest()
                    frm_sha = hashlib.sha256(f"e2e-frm-{sid}".encode()).hexdigest()
                    cur.execute(
                        """
                        insert into public.survey_videos (
                          id, org_id, survey_id, chapter_index, storage_path,
                          original_filename, file_size_bytes, sha256, upload_status
                        ) values (%s,%s,%s,1,%s,%s,2048,%s,'uploaded')
                        """,
                        (vid, org_id, sid, f"{org_id}/{sid}/v.mov", f"f{dt_idx}.mov", vid_sha),
                    )
                    cur.execute(
                        """
                        insert into public.processing_runs (
                          id, org_id, survey_id, video_id, pipeline_version,
                          model_name, model_version, license_status, idempotency_key, status
                        ) values (%s,%s,%s,%s,'1.0','mock','0.1.0','simulated',%s,'finalizado')
                        """,
                        (rid, org_id, sid, vid, f"e2e-dt-{rid}"),
                    )
                    cur.execute(
                        """
                        insert into public.video_frames (
                          id, org_id, survey_id, video_id, run_id, frame_index,
                          timestamp_ms, survey_timestamp_ms, storage_path, sha256,
                          is_uploaded_evidence, geom, chainage_km, position_confidence
                        ) values (
                          %s,%s,%s,%s,%s,1000,1000,1000,%s,%s,true,
                          extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1880, -31.4192),4326),
                          10.150,'B'
                        )
                        """,
                        (fid, org_id, sid, vid, rid, f"{org_id}/{sid}/f.jpg", frm_sha),
                    )
                    oid = uuid.uuid4()
                    cur.execute(
                        """
                        insert into public.observations (
                          id, org_id, survey_id, video_id, run_id, frame_id,
                          detection_index, indicator_group, class_code, proposed_severity,
                          confidence, bbox, geom, chainage_km, position_confidence,
                          model_name, model_version
                        ) values (
                          %s,%s,%s,%s,%s,%s,0,'baches','bache','alta',0.89,
                          '{"x":20,"y":30,"w":40,"h":30}'::jsonb,
                          extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1880,-31.4192),4326),
                          10.150,'B','mock','0.1.0'
                        )
                        """,
                        (oid, org_id, sid, vid, rid, fid),
                    )
                    cur.execute(
                        """
                        insert into public.observation_validations (
                          org_id, observation_id, decision, validated_by, technical_note
                        ) values (%s,%s,'confirmado',%s,'Confirmado cronológico')
                        """,
                        (org_id, oid, user_id),
                    )
                    cur.execute(
                        """
                        insert into public.paint_segment_aggregates (
                          org_id, survey_id, route_id, run_id, direction,
                          segment_km_start, segment_km_end, segment_length_m,
                          marking_type, avg_visible_continuity_pct, frames_count,
                          is_simulated, model_name, model_version
                        ) values (
                          %s,%s,%s,%s,'ascendente',10.100,10.200,100,'borde',
                          %s,8,true,'mock','0.1.0'
                        )
                        """,
                        (org_id, sid, route_id, rid, paint_pct),
                    )
            conn.commit()

        with httpx.Client(timeout=30.0) as client:
            # 4. Verificar vinculación automática de garantía (3 relevamientos vinculados)
            mw_status = client.get(
                f"{SUPABASE_URL}/rest/v1/marking_works_status_view?id=eq.{work['id']}",
                headers=headers,
            ).json()[0]
            assert mw_status["linked_surveys_count"] == 3, mw_status

            # 5. Consultar línea de tiempo (3 fechas) y comparador antes/después
            tl = client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/get_route_timeline_data",
                headers=headers,
                json={
                    "p_route_id": route_id,
                    "p_direction": "ascendente",
                    "p_segment_length_m": 100,
                },
            ).json()
            assert len(tl["surveys"]) == 3
            assert len(tl["paint_segments"]) >= 3

            nf1 = client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/find_nearest_frame_for_chainage",
                headers=headers,
                json={"p_survey_id": s1_id, "p_chainage_km": 10.150},
            ).json()
            nf3 = client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/find_nearest_frame_for_chainage",
                headers=headers,
                json={"p_survey_id": s3_id, "p_chainage_km": 10.150},
            ).json()
            assert nf1 is not None and nf3 is not None

            # 6. Exportación COCO + split por tramo sin fuga + persistencia + evaluación
            raw_items = [
                {
                    "frame_id": nf1["frame_id"],
                    "route_segment_key": f"{route_id}:asc:{10.0 + idx * 0.1:.3f}",
                    "image_filename": f"e2_{idx}.jpg",
                    "image_sha256": f"{idx:064x}",
                    "width": 320,
                    "height": 180,
                    "image_license": "internal_cordoba_dataset",
                    "annotated_by": "e2e",
                    "boxes": [{"class_code": "D00", "x": 10.0, "y": 10.0, "w": 30.0, "h": 30.0}],
                    "paint_polygons": [
                        {"marking_type": "borde", "polygon": [0.0, 90.0, 10.0, 90.0, 10.0, 180.0]}
                    ],
                }
                for idx in range(4)
            ]
            split_items = split_by_route_segment(raw_items)
            coco_dir = wd / "coco"
            coco_p, man_p = export_coco_dataset(split_items, coco_dir)
            reimported = import_coco_dataset(coco_p, man_p)
            assert len(reimported) == 4
            dv_id = persist_dataset_version(
                DB_URL,
                org_id=org_id,
                name=f"e2e-ds-{uuid.uuid4().hex[:5]}",
                version="1.0",
                description="E2E Etapa 2",
                split_config={"by": "route_segment_key"},
                items=reimported,
                manifest=json.loads(man_p.read_text()),
                created_by=user_id,
            )

            onnx_p = wd / "eval.onnx"
            meta_p = wd / "eval.json"
            t = helper.make_tensor(
                "c", TensorProto.FLOAT, [1, 1, 6], [10.0, 10.0, 40.0, 40.0, 0.9, 0.0]
            )
            g = helper.make_graph(
                [
                    helper.make_node("Constant", [], ["c"], value=t),
                    helper.make_node("Shape", ["images"], ["s"]),
                    helper.make_node("Identity", ["c"], ["det"]),
                ],
                "e2-eval",
                [helper.make_tensor_value_info("images", TensorProto.FLOAT, [1, 3, 64, 64])],
                [helper.make_tensor_value_info("det", TensorProto.FLOAT, [1, 1, 6])],
            )
            m = helper.make_model(g, opset_imports=[helper.make_opsetid("", 17)])
            m.ir_version = 9
            onnx.save(m, str(onnx_p))
            meta_p.write_text(
                json.dumps(
                    {
                        "model_name": "e2e-eval",
                        "model_version": "0.1.0",
                        "license": "Apache-2.0",
                        "classes": ["D00"],
                        "input_size": [64, 64],
                        "confidence_threshold": 0.5,
                    }
                )
            )
            eval_out = json.loads(
                subprocess.check_output(
                    [
                        "uv",
                        "run",
                        "--project",
                        "worker",
                        "python",
                        str(ROOT / "scripts/evaluate-model.py"),
                        "--task",
                        "pavement",
                        "--model",
                        str(onnx_p),
                        "--metadata",
                        str(meta_p),
                        "--dataset-dir",
                        str(coco_dir),
                        "--database-url",
                        DB_URL,
                    ],
                    text=True,
                )
            )
            persist_model_evaluation(
                DB_URL,
                org_id=org_id,
                dataset_version_id=dv_id,
                model_name="e2e-eval",
                model_version="0.1.0",
                task_type="pavement",
                metrics=eval_out["metrics"],
            )

            # 7. Crear borrador de informe, generar PDF con marca de agua y bloquear emisión
            rep = client.post(
                f"{SUPABASE_URL}/rest/v1/reports",
                headers={**headers, "Prefer": "return=representation"},
                json={
                    "org_id": org_id,
                    "route_id": route_id,
                    "direction": "ascendente",
                    "marking_work_id": work["id"],
                    "date_from": "2026-01-01",
                    "date_to": "2026-06-01",
                    "title": "Informe E2E Etapa 2 – RP 34",
                    "client_name": "Comitente Vial Córdoba",
                    "scope_text": "Trazabilidad cronológica pavimento + pintura",
                    "created_by": user_id,
                },
            ).json()[0]
            bundle = client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/get_report_evidence_bundle",
                headers=headers,
                json={"p_report_id": rep["id"]},
            ).json()
            assert bundle["contains_simulated"] is True

            bundle_file = wd / "bundle.json"
            pdf_out = wd / "draft.pdf"
            bundle_file.write_text(json.dumps(bundle), encoding="utf-8")
            node_cmd = (
                f"import fs from 'node:fs'; "
                f"import {{ buildDefensibleReportPdf }} from './src/lib/report-pdf.ts'; "
                f"const b = JSON.parse(fs.readFileSync('{bundle_file}', 'utf8')); "
                f"const {{ pdfBytes }} = await buildDefensibleReportPdf(b); "
                f"fs.writeFileSync('{pdf_out}', pdfBytes);"
            )
            subprocess.run(
                [
                    "pnpm",
                    "--dir",
                    str(ROOT / "web"),
                    "exec",
                    "node",
                    "--input-type=module",
                    "-e",
                    node_cmd,
                ],
                check=True,
            )

            pdf_text = extract_pdf_text(pdf_out.read_bytes())
            assert "CONTIENE RESULTADOS SIMULADOS - NO VALIDO COMO EVIDENCIA" in pdf_text
            assert mov_sha256 in pdf_text

            # Bloqueo de emisión cuando hay datos simulados
            pdf_sha = hashlib.sha256(pdf_out.read_bytes()).hexdigest()
            emit_fail = client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/emit_report",
                headers=headers,
                json={
                    "p_report_id": rep["id"],
                    "p_pdf_storage_path": f"{org_id}/{rep['id']}/v1.pdf",
                    "p_pdf_sha256": pdf_sha,
                    "p_snapshot": {},
                },
            )
            assert emit_fail.status_code == 400

            # Verificación pública como anon sobre video original
            anon_check = client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/verify_evidence_hash",
                headers={"apikey": anon_key, "Content-Type": "application/json"},
                json={"p_sha256": mov_sha256},
            ).json()
            assert anon_check["found"] is True and anon_check["entity_type"] == "video_original"

            # Verificación final directa en PostgreSQL
            with psycopg.connect(DB_URL) as conn:
                counts = conn.execute(
                    """
                    select
                      (select count(*) from public.route_milestones where route_id = %s),
                      (select count(*) from public.survey_marking_works where marking_work_id = %s),
                      (select count(*) from public.paint_segment_aggregates where route_id = %s),
                      (select count(*) from public.dataset_items where dataset_version_id = %s),
                      (select count(*) from public.model_evaluations where dataset_version_id = %s),
                      (select status from public.reports where id = %s)
                    """,
                    (route_id, work["id"], route_id, dv_id, dv_id, rep["id"]),
                ).fetchone()
                print(
                    json.dumps(
                        {
                            "e2e_etapa2": "PASS",
                            "route_id": route_id,
                            "milestones": counts[0],
                            "linked_surveys": counts[1],
                            "paint_segments": counts[2],
                            "dataset_items": counts[3],
                            "model_evaluations": counts[4],
                            "report_status": counts[5],
                            "pdf_bytes": len(pdf_out.read_bytes()),
                            "watermark_verified": True,
                            "anon_video_hash_verified": True,
                        },
                        indent=2,
                    )
                )


if __name__ == "__main__":
    main()
