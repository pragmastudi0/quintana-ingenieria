/**
 * Datos de prueba E2E sobre el Supabase local.
 *
 * - Usuarios: los del seed (supabase/seed.sql). El setup vuelve a ejecutar el seed, que es
 *   idempotente, para que también existan en una base levantada con una versión anterior.
 * - Ruta E2E con eje y dos mojones, que coincide con el GPX de fixtures/.
 * - Escenario de revisión: un relevamiento analizado por un modelo real (no simulado) en
 *   «revisión pendiente», con 10 deterioros (6 de confianza alta y 4 de confianza baja),
 *   sus fotogramas subidos al bucket y un «Video con kilometraje» listo para descargar.
 *
 * Se escribe directo en la base como postgres (el mismo camino que usan los tests del
 * worker) y se suben los archivos con la clave de servicio local, que nunca sale de la
 * máquina. Solo usa columnas que existen desde la primera versión con video con
 * kilometraje, para poder medir también versiones anteriores de la interfaz.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";

export const REPO_ROOT = path.resolve(__dirname, "../../..");
export const FIXTURES = path.resolve(__dirname, "../fixtures");

export const USUARIOS = {
  operador: { email: "operador@vial.local", password: "Operador2026!" },
  ingeniero: { email: "ingeniero@vial.local", password: "Ingeniero2026!" },
  admin: { email: "piloto@vial.local", password: "Piloto2026!" },
} as const;

export const RUTA_E2E = { code: "E2E-RN9", name: "Ruta de prueba E2E" };
/** Fecha del relevamiento ya analizado (el operador crea otro con la fecha del día). */
export const FECHA_ANALIZADO = "2026-01-10";
export const DETERIOROS = { alta: 6, baja: 4 };

type LocalEnv = { apiUrl: string; serviceKey: string; dbUrl: string };

export function localEnv(): LocalEnv {
  if (process.env.E2E_SUPABASE_URL && process.env.E2E_SERVICE_ROLE_KEY && process.env.E2E_DATABASE_URL) {
    return {
      apiUrl: process.env.E2E_SUPABASE_URL,
      serviceKey: process.env.E2E_SERVICE_ROLE_KEY,
      dbUrl: process.env.E2E_DATABASE_URL,
    };
  }
  const out = execFileSync("supabase", ["status", "-o", "env"], { cwd: REPO_ROOT, encoding: "utf8" });
  const env: Record<string, string> = {};
  for (const line of out.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"|"$/g, "");
  }
  if (!env.API_URL || !env.SERVICE_ROLE_KEY || !env.DB_URL) {
    throw new Error("No se pudo leer el Supabase local: corré «supabase start» en la raíz del repo.");
  }
  return { apiUrl: env.API_URL, serviceKey: env.SERVICE_ROLE_KEY, dbUrl: env.DB_URL };
}

async function subir(env: LocalEnv, bucket: string, objectPath: string, file: string, contentType: string) {
  const res = await fetch(`${env.apiUrl}/storage/v1/object/${bucket}/${objectPath}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.serviceKey}`,
      apikey: env.serviceKey,
      "Content-Type": contentType,
      "x-upsert": "true",
    },
    body: readFileSync(file),
  });
  if (!res.ok) throw new Error(`No se pudo subir ${bucket}/${objectPath}: ${res.status} ${await res.text()}`);
}

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

async function conectar() {
  const env = localEnv();
  const db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  return { env, db };
}

/** Usuarios del seed y ruta E2E con eje y dos mojones. Devuelve los ids. */
export async function prepararBase(): Promise<{ orgId: string; routeId: string }> {
  const { db } = await conectar();
  try {
    return await base(db);
  } finally {
    await db.end();
  }
}

async function base(db: Client): Promise<{ orgId: string; routeId: string }> {
  await db.query(readFileSync(path.join(REPO_ROOT, "supabase/seed.sql"), "utf8"));

  const org = await db.query<{ id: string }>("select id from public.organizations where slug = 'organizacion-inicial'");
  const orgId = org.rows[0].id;

  // Ruta E2E: eje norte-sur de ~220 m sobre el GPX de prueba y mojones km 10 y km 10,2.
  const ruta = await db.query<{ id: string }>(
    `insert into public.routes (org_id, code, name, axis_geom)
     values ($1, $2, $3, ST_SetSRID(ST_GeomFromText('LINESTRING(-64.188 -31.4205, -64.188 -31.4183)'), 4326))
     on conflict (org_id, code) do update set name = excluded.name
     returning id`,
    [orgId, RUTA_E2E.code, RUTA_E2E.name],
  );
  const routeId = ruta.rows[0].id;
  for (const [km, lat] of [
    [10, -31.4205],
    [10.2, -31.4187],
  ] as const) {
    await db.query(
      `insert into public.route_milestones (org_id, route_id, km, geom)
       select $1, $2, $3::numeric, ST_SetSRID(ST_MakePoint(-64.188, $4), 4326)
       where not exists (select 1 from public.route_milestones where route_id = $2 and km = $3::numeric)`,
      [orgId, routeId, km, lat],
    );
  }
  return { orgId, routeId };
}

/**
 * Base más un relevamiento analizado nuevo con 10 deterioros sin revisar y su video con
 * kilometraje. Saca de la bandeja los escenarios E2E anteriores que quedaron sin revisar.
 */
export async function crearEscenarioRevision(): Promise<{ surveyId: string; orgId: string }> {
  const { env, db } = await conectar();
  try {
    const { orgId, routeId } = await base(db);

    // Los escenarios anteriores que quedaron sin revisar (por ejemplo, de una corrida que
    // falló a mitad) salen de la bandeja: solo cuenta el escenario de esta corrida.
    await db.query(
      `update public.processing_runs set status = 'cancelado'
       where model_name = 'rfdetr-e2e' and status = 'revision_pendiente'`,
    );
    // Las bandejas Alta/Media/Baja se calibran con el historial de validaciones de la
    // empresa (desde 30). Se borran las validaciones de escenarios E2E anteriores para que
    // cada corrida vea las bandejas por defecto. Las validaciones son inmutables: el borrado
    // desactiva los triggers solo en esta transacción y solo toca datos del modelo E2E.
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `delete from public.observation_validations
       where observation_id in (select id from public.observations where model_name = 'rfdetr-e2e')`,
    );
    await db.query("commit");

    const surveyId = randomUUID();
    const videoId = randomUUID();
    const runId = randomUUID();
    const video = path.join(FIXTURES, "recorrido-e2e.mov");
    const frame = path.join(FIXTURES, "fotograma-e2e.jpg");
    const labeled = path.join(FIXTURES, "video-con-km-e2e.mp4");
    const gpx = path.join(FIXTURES, "recorrido-e2e.gpx");
    const videoPath = `${orgId}/${surveyId}/${videoId}/recorrido-e2e.mov`;
    const gpxPath = `${orgId}/${surveyId}/recorrido-e2e.gpx`;

    await subir(env, "survey-videos", videoPath, video, "video/quicktime");
    await subir(env, "survey-gps", gpxPath, gpx, "application/gpx+xml");
    await db.query(
      `insert into public.surveys (id, org_id, route_id, direction, survey_date, km_from, km_to,
         gps_source, external_gps_path)
       values ($1, $2, $3, 'ascendente', $4, 10, 10.2, 'gpx', $5)`,
      [surveyId, orgId, routeId, FECHA_ANALIZADO, gpxPath],
    );
    await db.query(
      `insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename,
         file_size_bytes, upload_status, sha256)
       values ($1, $2, $3, 1, $4, 'recorrido-e2e.mov', $5, 'uploaded', $6)`,
      [videoId, orgId, surveyId, videoPath, readFileSync(video).length, sha256(video)],
    );
    await db.query(
      `insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name,
         model_version, license_status, idempotency_key, status, frames_extracted, detections_count)
       values ($1, $2, $3, $4, '1.0', 'rfdetr-e2e', '0.0.1', 'internal_review', $5, 'revision_pendiente', $6, $6)`,
      [runId, orgId, surveyId, videoId, `e2e-${runId}`, DETERIOROS.alta + DETERIOROS.baja],
    );

    const total = DETERIOROS.alta + DETERIOROS.baja;
    const frameSha = sha256(frame);
    for (let i = 0; i < total; i++) {
      const frameId = randomUUID();
      const framePath = `${orgId}/${surveyId}/${runId}/f${String(i).padStart(3, "0")}.jpg`;
      const km = 10 + (i * 0.02);
      const lat = -31.4205 + i * 0.0002;
      await subir(env, "survey-frames", framePath, frame, "image/jpeg");
      await db.query(
        `insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms,
           survey_timestamp_ms, storage_path, sha256, width, height, geom, chainage_km, is_uploaded_evidence)
         values ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, 640, 360, ST_SetSRID(ST_MakePoint(-64.188, $10), 4326), $11, true)`,
        [frameId, orgId, surveyId, videoId, runId, i * 10, i * 700, framePath, frameSha, lat, km],
      );
      const alta = i < DETERIOROS.alta;
      await db.query(
        `insert into public.observations (org_id, survey_id, video_id, run_id, frame_id, detection_index,
           indicator_group, class_code, confidence, bbox, model_name, model_version, proposed_severity,
           geom, chainage_km)
         values ($1, $2, $3, $4, $5, 0, 'baches', 'bache', $6, $7, 'rfdetr-e2e', '0.0.1', 'media',
           ST_SetSRID(ST_MakePoint(-64.188, $8), 4326), $9)`,
        [
          orgId,
          surveyId,
          videoId,
          runId,
          frameId,
          alta ? 0.92 - i * 0.01 : 0.42 - (i - DETERIOROS.alta) * 0.01,
          JSON.stringify({ x: 260, y: 150, w: 120, h: 60, x1: 260, y1: 150, x2: 380, y2: 210 }),
          lat,
          km,
        ],
      );
    }

    const derivedPath = `${orgId}/${surveyId}/${runId}/video-con-km.mp4`;
    await subir(env, "survey-derivatives", derivedPath, labeled, "video/mp4");
    await db.query(
      `insert into public.video_derivatives (org_id, survey_id, run_id, source_video_id, source_sha256,
         derivative_type, storage_path, sha256, file_size_bytes, duration_seconds, width, height)
       values ($1, $2, $3, $4, $5, 'labeled_1080p_h264', $6, $7, $8, 3, 640, 360)`,
      [orgId, surveyId, runId, videoId, sha256(video), derivedPath, sha256(labeled), readFileSync(labeled).length],
    );

    return { surveyId, orgId };
  } finally {
    await db.end();
  }
}

/** Decisiones guardadas en la base para los deterioros de un relevamiento (última por deterioro). */
export async function decisionesDe(surveyId: string): Promise<Record<string, number>> {
  const { db } = await conectar();
  try {
    const res = await db.query<{ decision: string; n: string }>(
      `select decision, count(*) as n
       from (select distinct on (v.observation_id) v.decision
             from public.observation_validations v
             join public.observations o on o.id = v.observation_id
             where o.survey_id = $1
             order by v.observation_id, v.validated_at desc, v.id desc) d
       group by decision`,
      [surveyId],
    );
    return Object.fromEntries(res.rows.map((r) => [r.decision, Number(r.n)]));
  } finally {
    await db.end();
  }
}

/** Borrador de informe sobre la ruta E2E (para capturar la ficha de un informe). */
export async function crearBorradorInforme(titulo: string): Promise<string> {
  const { db } = await conectar();
  try {
    const { orgId, routeId } = await base(db);
    const res = await db.query<{ id: string }>(
      `insert into public.reports (org_id, route_id, direction, date_from, date_to, title, client_name, scope_text, created_by)
       values ($1, $2, 'ascendente', '2026-01-01', '2026-12-31', $3, 'Comitente de prueba E2E',
         'Evaluación de pavimento del tramo de prueba.', '00000000-0000-4000-8000-000000000004')
       returning id`,
      [orgId, routeId, titulo],
    );
    return res.rows[0].id;
  } finally {
    await db.end();
  }
}

/** Mojones de referencia guardados para un relevamiento (en su calibración más reciente). */
export async function mojonesDe(surveyId: string): Promise<number> {
  const { db } = await conectar();
  try {
    const res = await db.query<{ n: string }>(
      `select count(*) as n from public.survey_reference_milestones m
       where m.calibration_id = (select id from public.survey_chainage_calibrations
                                 where survey_id = $1 order by version desc limit 1)`,
      [surveyId],
    );
    return Number(res.rows[0].n);
  } finally {
    await db.end();
  }
}
