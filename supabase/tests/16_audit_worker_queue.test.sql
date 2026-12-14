-- Auditoría 2026-12-10 — Tanda 3 (IA y worker), parte base de datos.
-- M-14: la decisión de «último trabajo» se toma dentro de complete_job con la corrida bloqueada.
--       finish_detection_segment elige un único trabajo para agrupar la corrida entera (B-06).
-- A-07: observaciones con km de inicio y fin; detecciones crudas por fotograma.
-- M-12: pintura con borde izquierdo y derecho por separado y null cuando no es evaluable.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(21);

do $$
declare
  v_org uuid := 'a1600000-0000-4000-8000-0000000000a1';
  v_op uuid := 'a1600000-0000-4000-8000-0000000000b1';
  v_survey uuid := 'a1600000-0000-4000-8000-0000000000d1';
  v_video uuid := 'a1600000-0000-4000-8000-0000000000e1';
  v_run uuid := 'a1600000-0000-4000-8000-0000000000f1';
  v_run2 uuid := 'a1600000-0000-4000-8000-0000000000f2';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values (v_op, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't3_op@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values (v_org, 'T3 Org', 't3-org');
  insert into public.organization_members (org_id, user_id, role) values (v_org, v_op, 'operator');
  insert into public.routes (id, org_id, code, name) values
    ('a1600000-0000-4000-8000-0000000000c1', v_org, 'T3-R', 'Ruta T3');
  insert into public.surveys (id, org_id, route_id, direction, survey_date, created_by)
    values (v_survey, v_org, 'a1600000-0000-4000-8000-0000000000c1', 'ascendente', '2026-12-01', v_op);
  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status, uploaded_by)
    values (v_video, v_org, v_survey, 1, 'org/t3/a.mp4', 'a.mp4', 10, repeat('a', 64), 'uploaded', v_op);

  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    (v_run, v_org, v_survey, v_video, '1.0', 'rfdetr-small-rdd2022', '0.1.0-rdd2022', 'internal_review', 't3-run', 'procesando'),
    (v_run2, v_org, v_survey, v_video, '1.0', 'rfdetr-small-rdd2022', '0.1.0-rdd2022', 'internal_review', 't3-run2', 'procesando');

  -- Dos tramos de detección en paralelo, cada uno tomado por un worker distinto.
  insert into public.processing_jobs (org_id, run_id, video_id, job_type, segment_index, idempotency_key, status, locked_by, attempts, lease_expires_at) values
    (v_org, v_run, v_video, 'detect_defects', 0, 't3-det-0', 'running', 'w-a', 1, now() + interval '5 minutes'),
    (v_org, v_run, v_video, 'detect_defects', 1, 't3-det-1', 'running', 'w-b', 1, now() + interval '5 minutes'),
    (v_org, v_run2, v_video, 'detect_defects', 0, 't3-r2-det-0', 'running', 'w-a', 1, now() + interval '5 minutes');
  insert into public.processing_jobs (org_id, run_id, video_id, job_type, segment_index, idempotency_key, status) values
    (v_org, v_run2, v_video, 'render_labeled_video', 0, 't3-r2-render', 'queued');
end;
$$;

create function pg_temp.job(p_key text) returns uuid
language sql as $$ select id from public.processing_jobs where idempotency_key = p_key $$;

create function pg_temp.run_status(p_id uuid) returns text
language sql as $$ select status from public.processing_runs where id = p_id $$;

-- Esquema -----------------------------------------------------------------------------------
select has_column('public', 'observations', 'chainage_start_km', 'A-07: observations.chainage_start_km');
select has_column('public', 'observations', 'chainage_end_km', 'A-07: observations.chainage_end_km');
select has_table('public', 'frame_detections', 'B-06: detecciones crudas por fotograma para agrupar por corrida');
select has_column('public', 'frame_paint_metrics', 'edge_left_pct', 'M-12: borde izquierdo por separado');
select has_column('public', 'frame_paint_metrics', 'edge_right_pct', 'M-12: borde derecho por separado');
select col_is_null('public', 'frame_paint_metrics', 'edge_line_continuity_pct', 'M-12: borde admite null (no evaluable)');
select col_is_null('public', 'frame_paint_metrics', 'center_line_continuity_pct', 'M-12: eje admite null (no evaluable)');
select ok(
  exists (
    select 1 from pg_constraint
    where conname = 'paint_segment_aggregates_marking_type_check'
      and pg_get_constraintdef(oid) like '%borde_izquierdo%'
      and pg_get_constraintdef(oid) like '%borde_derecho%'
  ),
  'M-12: marking_type admite borde_izquierdo y borde_derecho'
);

-- M-14 / B-06: un único trabajo agrupa la corrida ----------------------------------------------
select is(
  public.finish_detection_segment(pg_temp.job('t3-det-0'), 'w-a'),
  false,
  'M-14: el primer tramo en terminar no agrupa (el otro sigue detectando)'
);
select is(
  public.finish_detection_segment(pg_temp.job('t3-det-1'), 'w-b'),
  true,
  'M-14: el último tramo en terminar agrupa la corrida entera'
);
select is(
  public.finish_detection_segment(pg_temp.job('t3-det-1'), 'w-b'),
  true,
  'M-14: al reintentar, el mismo trabajo sigue siendo el que agrupa'
);
select is(
  public.finish_detection_segment(pg_temp.job('t3-det-0'), 'w-a'),
  false,
  'M-14: ningún otro trabajo agrupa una vez elegido uno'
);
select throws_ok(
  $$select public.finish_detection_segment((select id from public.processing_jobs where idempotency_key = 't3-det-0'), 'w-otro')$$,
  'P0001',
  null,
  'M-14: solo el worker dueño del trabajo puede marcarlo'
);

-- Carrera de la auditoría: A ya contó pendientes (B corría) pero cierra después de B.
-- B cierra primero: A sigue corriendo, la corrida queda en procesando.
select lives_ok(
  $$select public.complete_job((select id from public.processing_jobs where idempotency_key = 't3-det-1'), 'w-b', '[]'::jsonb, null, null, true)$$,
  'M-14: complete_job con p_settle_run'
);
select is(pg_temp.run_status('a1600000-0000-4000-8000-0000000000f1'), 'procesando', 'M-14: con A en curso la corrida sigue procesando');
select lives_ok(
  $$select public.complete_job((select id from public.processing_jobs where idempotency_key = 't3-det-0'), 'w-a', '[]'::jsonb, null, null, true)$$,
  'M-14: A cierra después'
);
select is(
  pg_temp.run_status('a1600000-0000-4000-8000-0000000000f1'),
  'revision_pendiente',
  'M-14: el último en cerrar deja la corrida en revisión (no queda en procesando para siempre)'
);

-- Un render pendiente mantiene la corrida en procesando.
select lives_ok(
  $$select public.complete_job((select id from public.processing_jobs where idempotency_key = 't3-r2-det-0'), 'w-a', '[]'::jsonb, null, null, true)$$,
  'M-14: cierre de detección con render pendiente'
);
select is(pg_temp.run_status('a1600000-0000-4000-8000-0000000000f2'), 'procesando', 'M-14: render pendiente → procesando');

-- Permisos -------------------------------------------------------------------------------------
select ok(
  not has_function_privilege('authenticated', 'public.finish_detection_segment(uuid, text)', 'execute'),
  'M-14: authenticated no ejecuta finish_detection_segment'
);
select ok(
  not has_function_privilege('authenticated', 'public.complete_job(uuid, text, jsonb, text, text, boolean)', 'execute'),
  'M-14: authenticated no ejecuta complete_job'
);

select * from finish();
rollback;
