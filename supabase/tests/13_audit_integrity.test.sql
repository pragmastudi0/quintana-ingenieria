-- Auditoría 2026-12-10 — Tanda 1: integridad de evidencia.
-- Hallazgos: C-01, C-02, A-01, A-02, M-01, M-05, B-01, B-02, B-03, B-13, N-01, N-02.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

-- Cuenta filas afectadas por una sentencia ejecutada con el rol actual (RLS incluida).
create function pg_temp.affected(p_sql text) returns int language plpgsql as $f$
declare n int;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
end;
$f$;
grant execute on function pg_temp.affected(text) to public;

select plan(43);

do $$
declare
  v_org_a uuid := 'a1300000-0000-4000-8000-0000000000a1';
  v_org_b uuid := 'a1300000-0000-4000-8000-0000000000b1';
  v_admin_a uuid := 'a1300000-0000-4000-8000-000000000001';
  v_valid_a uuid := 'a1300000-0000-4000-8000-000000000002';
  v_oper_a uuid := 'a1300000-0000-4000-8000-000000000003';
  v_viewer_a uuid := 'a1300000-0000-4000-8000-000000000004';
  v_admin_b uuid := 'a1300000-0000-4000-8000-000000000005';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_admin_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a13_admin_a@test.local', 'x', now(), now(), now(), '', '', '', ''),
    (v_valid_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a13_valid_a@test.local', 'x', now(), now(), now(), '', '', '', ''),
    (v_oper_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a13_oper_a@test.local', 'x', now(), now(), now(), '', '', '', ''),
    (v_viewer_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a13_viewer_a@test.local', 'x', now(), now(), now(), '', '', '', ''),
    (v_admin_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a13_admin_b@test.local', 'x', now(), now(), now(), '', '', '', '');

  insert into public.organizations (id, name, slug) values (v_org_a, 'A13 Org A', 'a13-org-a'), (v_org_b, 'A13 Org B', 'a13-org-b');
  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_admin_a, 'admin'), (v_org_a, v_valid_a, 'validator'),
    (v_org_a, v_oper_a, 'operator'), (v_org_a, v_viewer_a, 'viewer'),
    (v_org_b, v_admin_b, 'admin');

  insert into public.routes (id, org_id, code, name, axis_geom) values
    ('a1300000-0000-4000-8000-00000000a0a1', v_org_a, 'A13-R1', 'Ruta real', extensions.ST_GeomFromText('LINESTRING(-64.0 -31.0, -64.0 -31.1)', 4326)),
    ('a1300000-0000-4000-8000-00000000a0a2', v_org_a, 'A13-R2', 'Ruta simulada', null),
    ('a1300000-0000-4000-8000-00000000b0b1', v_org_b, 'A13-RB', 'Ruta B', null);

  insert into public.surveys (id, org_id, route_id, direction, survey_date, created_by) values
    ('a1300000-0000-4000-8000-00000005a001', v_org_a, 'a1300000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-04-01', v_admin_a),
    ('a1300000-0000-4000-8000-00000005a002', v_org_a, 'a1300000-0000-4000-8000-00000000a0a2', 'ascendente', '2026-04-01', v_admin_a),
    ('a1300000-0000-4000-8000-00000005a003', v_org_a, 'a1300000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-05-01', v_admin_a);

  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status, uploaded_by) values
    ('a1300000-0000-4000-8000-00000007a001', v_org_a, 'a1300000-0000-4000-8000-00000005a001', 1, v_org_a || '/s1/v1/orig.mp4', 'orig.mp4', 2048, repeat('1', 64), 'uploaded', v_oper_a),
    ('a1300000-0000-4000-8000-00000007a002', v_org_a, 'a1300000-0000-4000-8000-00000005a002', 1, v_org_a || '/s2/v2/sim.mp4', 'sim.mp4', 2048, repeat('2', 64), 'uploaded', v_oper_a),
    ('a1300000-0000-4000-8000-00000007a003', v_org_a, 'a1300000-0000-4000-8000-00000005a003', 1, v_org_a || '/s3/v3/new.mp4', 'new.mp4', 4096, null, 'uploading', v_oper_a);

  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    ('a1300000-0000-4000-8000-00000009a001', v_org_a, 'a1300000-0000-4000-8000-00000005a001', 'a1300000-0000-4000-8000-00000007a001', '1.0', 'rfdetr', '0.1.0', 'verified', 'a13-real', 'finalizado'),
    ('a1300000-0000-4000-8000-00000009a002', v_org_a, 'a1300000-0000-4000-8000-00000005a002', 'a1300000-0000-4000-8000-00000007a002', '1.0', 'mock', '0.1.0', 'simulated', 'a13-mock', 'finalizado');

  insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256, is_uploaded_evidence) values
    ('a1300000-0000-4000-8000-0000000fa001', v_org_a, 'a1300000-0000-4000-8000-00000005a001', 'a1300000-0000-4000-8000-00000007a001', 'a1300000-0000-4000-8000-00000009a001', 0, 0, 0, v_org_a || '/f/0.jpg', repeat('f', 64), false);

  insert into public.observations (id, org_id, survey_id, video_id, run_id, frame_id, indicator_group, class_code, confidence, bbox, model_name, model_version) values
    ('a1300000-0000-4000-8000-0000000ba001', v_org_a, 'a1300000-0000-4000-8000-00000005a001', 'a1300000-0000-4000-8000-00000007a001', 'a1300000-0000-4000-8000-00000009a001', 'a1300000-0000-4000-8000-0000000fa001', 'baches', 'bache', 0.9, '{}', 'rfdetr', '0.1.0');

  insert into public.reports (id, org_id, route_id, direction, date_from, date_to, title, client_name, scope_text, created_by) values
    ('a1300000-0000-4000-8000-0000000ea001', v_org_a, 'a1300000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-03-01', '2026-04-30', 'Real', 'C', 'alcance', v_admin_a),
    ('a1300000-0000-4000-8000-0000000ea002', v_org_a, 'a1300000-0000-4000-8000-00000000a0a2', 'ascendente', '2026-03-01', '2026-04-30', 'Con mock', 'C', 'alcance', v_admin_a),
    ('a1300000-0000-4000-8000-0000000ea003', v_org_a, 'a1300000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-05-01', '2026-05-30', 'Otro', 'C', 'alcance', v_admin_a);

  insert into storage.objects (bucket_id, name, metadata) values
    ('survey-videos', v_org_a || '/s1/v1/orig.mp4', '{"etag":"ORIGINAL"}'),
    ('survey-reports', v_org_a || '/a1300000-0000-4000-8000-0000000ea001/v1.pdf', '{"etag":"PDF"}');
end;
$$;

-- =====================================================================
-- C-01: solo emit_report (servidor) puede emitir
-- =====================================================================
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1300000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select throws_ok(
  $$update public.reports set status = 'emitido', version_number = 1, pdf_sha256 = repeat('c', 64) where id = 'a1300000-0000-4000-8000-0000000ea001'$$,
  '42501', null, 'C-01: UPDATE directo a emitido rechazado (sin privilegio de columna)');
select throws_ok(
  $$insert into public.reports (org_id, route_id, direction, date_from, date_to, title, client_name, scope_text, status, version_number, pdf_sha256)
    values ('a1300000-0000-4000-8000-0000000000a1', 'a1300000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-01-01', '2026-12-31', 'Falso', 'C', 'a', 'emitido', 2, repeat('d', 64))$$,
  '42501', null, 'C-01: INSERT de informe ya emitido rechazado');
select throws_ok(
  $$update public.reports set pdf_sha256 = repeat('e', 64) where id = 'a1300000-0000-4000-8000-0000000ea001'$$,
  '42501', null, 'C-01: el cliente no puede fijar pdf_sha256');
select throws_ok(
  $$insert into public.reports (org_id, route_id, direction, date_from, date_to, title, client_name, scope_text, contains_simulated)
    values ('a1300000-0000-4000-8000-0000000000a1', 'a1300000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-01-01', '2026-12-31', 'X', 'C', 'a', false)$$,
  '42501', null, 'C-01: contains_simulated no lo escribe el cliente');
select ok(
  not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'emit_report'
                and has_function_privilege('authenticated', p.oid, 'execute')),
  'C-01: authenticated no ejecuta ninguna versión de emit_report');

reset role;
set local role service_role;
select throws_ok(
  $$update public.reports set status = 'emitido', version_number = 9, pdf_sha256 = repeat('c', 64) where id = 'a1300000-0000-4000-8000-0000000ea003'$$,
  'P0001', null, 'C-01: ni service_role pasa a emitido sin emit_report');
select throws_ok(
  $$select public.emit_report('a1300000-0000-4000-8000-0000000ea001'::uuid, 'a1300000-0000-4000-8000-000000000003'::uuid,
      'a1300000-0000-4000-8000-0000000000a1/a1300000-0000-4000-8000-0000000ea001/v1.pdf', repeat('a', 64), '{}'::jsonb)$$,
  'P0001', null, 'C-01: emit_report rechaza a un actor que no es admin');
select throws_ok(
  $$select public.emit_report('a1300000-0000-4000-8000-0000000ea001'::uuid, 'a1300000-0000-4000-8000-000000000001'::uuid,
      'otra/ruta.pdf', repeat('a', 64), '{}'::jsonb)$$,
  'P0001', null, 'C-01: emit_report rechaza una ruta de PDF no canónica');
select throws_ok(
  $$select public.emit_report('a1300000-0000-4000-8000-0000000ea003'::uuid, 'a1300000-0000-4000-8000-000000000001'::uuid,
      'a1300000-0000-4000-8000-0000000000a1/a1300000-0000-4000-8000-0000000ea003/v1.pdf', repeat('a', 64), '{}'::jsonb)$$,
  'P0001', null, 'C-01: emit_report exige que el PDF exista en Storage');
select throws_ok(
  $$select public.emit_report('a1300000-0000-4000-8000-0000000ea002'::uuid, 'a1300000-0000-4000-8000-000000000001'::uuid,
      'a1300000-0000-4000-8000-0000000000a1/a1300000-0000-4000-8000-0000000ea002/v1.pdf', repeat('a', 64), '{}'::jsonb)$$,
  'P0001', null, 'C-01: emit_report calcula en el servidor que el período tiene una corrida simulada');
select is(
  (select status || ':' || version_number || ':' || contains_simulated::text
   from public.emit_report('a1300000-0000-4000-8000-0000000ea001'::uuid, 'a1300000-0000-4000-8000-000000000001'::uuid,
      'a1300000-0000-4000-8000-0000000000a1/a1300000-0000-4000-8000-0000000ea001/v1.pdf', repeat('a', 64), '{}'::jsonb)),
  'emitido:1:false', 'C-01: emisión por el camino oficial funciona');
reset role;
set local role anon;
select is((public.verify_evidence_hash(repeat('d', 64)) ->> 'found')::boolean, false,
  'C-01: /verificar no certifica un hash que nunca se emitió');
reset role;

-- =====================================================================
-- C-02 / B-02: Storage sin sobrescritura
-- =====================================================================
select is(
  (select count(*)::int from pg_policies where schemaname = 'storage' and tablename = 'objects' and cmd in ('UPDATE', 'ALL')),
  0, 'C-02: no hay políticas UPDATE en storage.objects');
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1300000-0000-4000-8000-000000000001', true);
select is(
  pg_temp.affected($q$update storage.objects set metadata = '{"etag":"ADULTERADO"}'
              where bucket_id = 'survey-videos' and name = 'a1300000-0000-4000-8000-0000000000a1/s1/v1/orig.mp4'$q$),
  0, 'C-02: un miembro no puede sobrescribir un video original');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('survey-reports', 'a1300000-0000-4000-8000-0000000000a1/x/v9.pdf')$$,
  '42501', null, 'C-02: el cliente no escribe PDFs de informes (solo el servidor)');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('survey-frames', 'a1300000-0000-4000-8000-0000000000a1/a1300000-0000-4000-8000-00000005a001/evidencia/falsa.jpg')$$,
  '42501', null, 'B-02: survey-frames rechaza JPEG fuera de milestones/');
select lives_ok(
  $$insert into storage.objects (bucket_id, name) values ('survey-frames', 'a1300000-0000-4000-8000-0000000000a1/a1300000-0000-4000-8000-00000005a001/milestones/cal-1-A.jpg')$$,
  'B-02: survey-frames acepta capturas de mojones del propio relevamiento');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('survey-frames', 'a1300000-0000-4000-8000-0000000000a1/a1300000-0000-4000-8000-00000000ffff/milestones/cal-1-A.jpg')$$,
  '42501', null, 'B-02: survey-frames rechaza un relevamiento inexistente u otro');
reset role;
select ok(
  not has_column_privilege('authenticated', 'public.surveys', 'external_gps_sha256', 'UPDATE')
  and not has_column_privilege('authenticated', 'public.surveys', 'external_gps_sha256', 'INSERT'),
  'B-03: el sha del GPX existe y solo lo escribe el servidor');

-- =====================================================================
-- A-01: metadatos del video original
-- =====================================================================
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1300000-0000-4000-8000-000000000003', true);
select throws_ok(
  $$update public.survey_videos set survey_id = 'a1300000-0000-4000-8000-00000005a003' where id = 'a1300000-0000-4000-8000-00000007a001'$$,
  '42501', null, 'A-01: no se puede mover un original a otro relevamiento');
select throws_ok(
  $$update public.survey_videos set sha256 = repeat('9', 64) where id = 'a1300000-0000-4000-8000-00000007a003'$$,
  '42501', null, 'A-01: el cliente no fija sha256');
select throws_ok(
  $$update public.survey_videos set recorded_at = '2000-01-01' where id = 'a1300000-0000-4000-8000-00000007a001'$$,
  '42501', null, 'A-01: el cliente no cambia recorded_at');
select throws_ok(
  $$update public.survey_videos set duration_seconds = 1, chapter_index = 7, time_offset_seconds = 999 where id = 'a1300000-0000-4000-8000-00000007a001'$$,
  '42501', null, 'A-01: el cliente no cambia duración, capítulo ni desfase');
select throws_ok(
  $$insert into public.survey_videos (org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status)
    values ('a1300000-0000-4000-8000-0000000000a1', 'a1300000-0000-4000-8000-00000005a003', 2, 'a1300000-0000-4000-8000-0000000000a1/s3/x/y.mp4', 'y.mp4', 1, repeat('1', 64), 'uploading')$$,
  '42501', null, 'A-01: el cliente no inserta un sha256');
select lives_ok(
  $$update public.survey_videos set upload_status = 'uploaded' where id = 'a1300000-0000-4000-8000-00000007a003'$$,
  'A-01: el cliente sí marca el fin de la subida');
reset role;
set local role service_role;
select throws_ok(
  $$update public.survey_videos set survey_id = 'a1300000-0000-4000-8000-00000005a003' where id = 'a1300000-0000-4000-8000-00000007a001'$$,
  'P0001', null, 'A-01: survey_id queda congelado una vez subido (también para service_role)');
reset role;

-- =====================================================================
-- A-02: validaciones solo por RPC y con hora del servidor
-- =====================================================================
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1300000-0000-4000-8000-000000000002', true);
select throws_ok(
  $$insert into public.observation_validations (org_id, observation_id, decision, validated_by, validated_at)
    values ('a1300000-0000-4000-8000-0000000000a1', 'a1300000-0000-4000-8000-0000000ba001', 'corregido', 'a1300000-0000-4000-8000-000000000002', '2099-01-01')$$,
  '42501', null, 'A-02: INSERT directo de validación rechazado');
reset role;
set local role service_role;
insert into public.observation_validations (org_id, observation_id, decision, validated_class_code, validated_by, validated_at)
values ('a1300000-0000-4000-8000-0000000000a1', 'a1300000-0000-4000-8000-0000000ba001', 'corregido', 'bache', 'a1300000-0000-4000-8000-000000000002', '2099-01-01');
select ok(
  (select max(validated_at) from public.observation_validations where observation_id = 'a1300000-0000-4000-8000-0000000ba001') < now() + interval '1 minute',
  'A-02: validated_at lo fija el servidor aunque se envíe 2099');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1300000-0000-4000-8000-000000000002', true);
select lives_ok(
  $$select public.validate_observation('a1300000-0000-4000-8000-0000000ba001'::uuid, 'rechazado', null, null, 'rechazo real')$$,
  'A-02: el validador valida por RPC');
select is(
  (select validation_status from public.observations_with_status where id = 'a1300000-0000-4000-8000-0000000ba001'),
  'rechazado', 'A-02: la última validación por RPC es la vigente');
reset role;

-- =====================================================================
-- M-01 / B-13: TRUNCATE y video_frames
-- =====================================================================
select is(
  (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p')
     and (has_table_privilege('anon', c.oid, 'TRUNCATE') or has_table_privilege('authenticated', c.oid, 'TRUNCATE'))),
  0, 'M-01: anon y authenticated no tienen TRUNCATE en ninguna tabla');
select is(
  (select count(*)::int from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and not t.tgisinternal and (t.tgtype & 32) = 32
     and c.relname in ('observations', 'observation_validations', 'processing_events', 'survey_videos', 'reports', 'report_shares',
                       'survey_reference_milestones', 'frame_chainage_versions', 'video_derivatives', 'dataset_versions',
                       'dataset_items', 'model_evaluations', 'video_frames', 'survey_chainage_calibrations')),
  14, 'M-01: las 14 tablas de evidencia tienen trigger BEFORE TRUNCATE');
set local role service_role;
select throws_ok($$truncate public.observation_validations$$, 'P0001', null, 'M-01: TRUNCATE de evidencia rechazado aun para service_role');
select throws_ok(
  $$update public.video_frames set sha256 = repeat('0', 64) where id = 'a1300000-0000-4000-8000-0000000fa001'$$,
  'P0001', null, 'B-13: el sha de un fotograma es inmutable');
select throws_ok(
  $$delete from public.video_frames where id = 'a1300000-0000-4000-8000-0000000fa001'$$,
  'P0001', null, 'B-13: un fotograma de evidencia no se borra');
select lives_ok(
  $$update public.video_frames set is_uploaded_evidence = true, chainage_km = 1.5, position_confidence = 'B' where id = 'a1300000-0000-4000-8000-0000000fa001'$$,
  'B-13: el worker sigue pudiendo marcar evidencia y recalcular progresiva');
reset role;

-- =====================================================================
-- M-05: project_point_on_route no sirve rutas ajenas
-- =====================================================================
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1300000-0000-4000-8000-000000000005', true);
select is(
  (select chainage_km from public.project_point_on_route('a1300000-0000-4000-8000-00000000a0a1'::uuid, -64.0, -31.05)),
  null, 'M-05: un usuario de otra organización no obtiene progresivas de la ruta ajena');
select is(
  (select position_confidence from public.project_point_on_route('a1300000-0000-4000-8000-00000000a0a1'::uuid, -64.0, -31.05)),
  'none', 'M-05: la respuesta para ruta ajena es la misma que para ruta inexistente');
reset role;

-- =====================================================================
-- B-01: EXECUTE de funciones
-- =====================================================================
select is(
  (select coalesce(array_agg(distinct p.proname::text order by p.proname::text), '{}')
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')),
  array['verify_evidence_hash'], 'B-01: anon solo ejecuta verify_evidence_hash');
select ok(
  not has_function_privilege('authenticated', 'public.sync_marking_works_for_survey(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.sync_surveys_for_marking_work(uuid)', 'execute'),
  'B-01: las funciones sync_* no son ejecutables por usuarios');

-- =====================================================================
-- N-01 / N-02: referencias cruzadas entre organizaciones y corridas directas
-- =====================================================================
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1300000-0000-4000-8000-000000000001', true);
select throws_ok(
  $$insert into public.surveys (org_id, route_id, direction, survey_date) values ('a1300000-0000-4000-8000-0000000000a1', 'a1300000-0000-4000-8000-00000000b0b1', 'ascendente', '2026-06-01')$$,
  '42501', null, 'N-01: no se crea un relevamiento propio sobre una ruta de otra organización');
select throws_ok(
  $$insert into public.reports (org_id, route_id, direction, date_from, date_to, title, client_name, scope_text)
    values ('a1300000-0000-4000-8000-0000000000a1', 'a1300000-0000-4000-8000-00000000b0b1', 'ascendente', '2026-01-01', '2026-12-31', 'X', 'C', 'a')$$,
  '42501', null, 'N-01: no se crea un informe propio sobre una ruta de otra organización');
select throws_ok(
  $$insert into public.processing_runs (org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key)
    values ('a1300000-0000-4000-8000-0000000000a1', 'a1300000-0000-4000-8000-00000005a001', 'a1300000-0000-4000-8000-00000007a001', '1.0', 'rfdetr', '9', 'verified', 'forjada')$$,
  '42501', null, 'N-02: no se inserta una corrida «verificada» directamente');
reset role;

select * from finish();
rollback;
