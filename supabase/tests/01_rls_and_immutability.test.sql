begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(66);

-- ---------------------------------------------------------------------------
-- Fixtures: dos organizaciones aisladas (A y B) con usuarios y datos completos
-- ---------------------------------------------------------------------------
do $$
declare
  v_org_a uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_user_a uuid := '11111111-1111-1111-1111-111111111111';
  v_user_b uuid := '22222222-2222-2222-2222-222222222222';
  v_route_a uuid := '33333333-3333-3333-3333-333333333331';
  v_route_b uuid := '33333333-3333-3333-3333-333333333332';
  v_survey_a uuid := '44444444-4444-4444-4444-444444444441';
  v_survey_b uuid := '44444444-4444-4444-4444-444444444442';
  v_video_a uuid := '55555555-5555-5555-5555-555555555551';
  v_video_a_uploading uuid := '55555555-5555-5555-5555-555555555553';
  v_video_b uuid := '55555555-5555-5555-5555-555555555552';
  v_run_a uuid := '66666666-6666-6666-6666-666666666661';
  v_run_b uuid := '66666666-6666-6666-6666-666666666662';
  v_job_a uuid := '77777777-7777-7777-7777-777777777771';
  v_job_b uuid := '77777777-7777-7777-7777-777777777772';
  v_frame_a uuid := '88888888-8888-8888-8888-888888888881';
  v_frame_b uuid := '88888888-8888-8888-8888-888888888882';
  v_obs_a uuid := '99999999-9999-9999-9999-999999999991';
  v_obs_b uuid := '99999999-9999-9999-9999-999999999992';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_user_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'user_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_user_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'user_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'Org A', 'pgtap-org-a'),
    (v_org_b, 'Org B', 'pgtap-org-b');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_user_a, 'admin'),
    (v_org_b, v_user_b, 'admin');

  insert into public.routes (id, org_id, code, name) values
    (v_route_a, v_org_a, 'RN-9-A', 'Ruta A'),
    (v_route_b, v_org_b, 'RN-9-B', 'Ruta B');

  insert into public.surveys (id, org_id, route_id, km_from, km_to, direction, survey_date, camera_model, gps_source, created_by) values
    (v_survey_a, v_org_a, v_route_a, 10.0, 20.0, 'ascendente', '2026-12-01', 'iPhone', 'gpx', v_user_a),
    (v_survey_b, v_org_b, v_route_b, 30.0, 40.0, 'descendente', '2026-12-01', 'iPhone', 'gpx', v_user_b);

  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status, uploaded_by) values
    (v_video_a, v_org_a, v_survey_a, 1, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/s/v1.mp4', 'v1.mp4', 1024, 'sha256-a-fixed', 'uploaded', v_user_a),
    (v_video_a_uploading, v_org_a, v_survey_a, 2, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/s/v2.mp4', 'v2.mp4', 2048, null, 'uploading', v_user_a),
    (v_video_b, v_org_b, v_survey_b, 1, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/s/vb.mp4', 'vb.mp4', 1024, 'sha256-b-fixed', 'uploaded', v_user_b);

  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status, created_by) values
    (v_run_a, v_org_a, v_survey_a, v_video_a, '1.0', 'rf-detr', '0.1', 'internal_review', 'pgtap-run-a', 'revision_pendiente', v_user_a),
    (v_run_b, v_org_b, v_survey_b, v_video_b, '1.0', 'rf-detr', '0.1', 'internal_review', 'pgtap-run-b', 'revision_pendiente', v_user_b);

  insert into public.processing_jobs (id, org_id, run_id, video_id, job_type, segment_index, idempotency_key, status) values
    (v_job_a, v_org_a, v_run_a, v_video_a, 'process_video', 0, 'pgtap-job-a', 'completed'),
    (v_job_b, v_org_b, v_run_b, v_video_b, 'process_video', 0, 'pgtap-job-b', 'completed');

  insert into public.processing_events (id, org_id, run_id, job_id, from_status, to_status, message, actor_id) values
    ('aaaa1111-1111-1111-1111-111111111111', v_org_a, v_run_a, v_job_a, 'en_cola', 'procesando', 'evento A', v_user_a),
    ('bbbb1111-1111-1111-1111-111111111111', v_org_b, v_run_b, v_job_b, 'en_cola', 'procesando', 'evento B', v_user_b);

  insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256) values
    (v_frame_a, v_org_a, v_survey_a, v_video_a, v_run_a, 1, 1000, 1000, 'frames/a1.jpg', 'frame-sha-a'),
    (v_frame_b, v_org_b, v_survey_b, v_video_b, v_run_b, 1, 1000, 1000, 'frames/b1.jpg', 'frame-sha-b');

  insert into public.observations (id, org_id, survey_id, video_id, run_id, frame_id, detection_index, indicator_group, class_code, proposed_severity, confidence, bbox, model_name, model_version) values
    (v_obs_a, v_org_a, v_survey_a, v_video_a, v_run_a, v_frame_a, 0, 'fisuras', 'fisura_longitudinal', 'media', 0.8700, '{"x":0.1,"y":0.2,"w":0.3,"h":0.4}', 'rf-detr', '0.1'),
    (v_obs_b, v_org_b, v_survey_b, v_video_b, v_run_b, v_frame_b, 0, 'baches', 'bache', 'alta', 0.9100, '{"x":0.2,"y":0.3,"w":0.2,"h":0.2}', 'rf-detr', '0.1');

  insert into public.observation_validations (id, org_id, observation_id, decision, validated_class_code, validated_severity, technical_note, validated_by) values
    ('bbbb2222-2222-2222-2222-222222222222', v_org_b, v_obs_b, 'confirmado', 'bache', 'alta', 'validación B', v_user_b);
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Aislamiento multi-organización (usuario de Org A vs datos de Org B)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

-- Lectura: ve Org A y no ve Org B en ninguna tabla ni vista
select is((select count(*)::int from public.organizations where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 1, 'user A ve su organización');
select is((select count(*)::int from public.organizations where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve organización B');
select is((select count(*)::int from public.organization_members where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve miembros de B');
select is((select count(*)::int from public.routes where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve rutas de B');
select is((select count(*)::int from public.surveys where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve relevamientos de B');
select is((select count(*)::int from public.survey_videos where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve videos de B');
select is((select count(*)::int from public.processing_runs where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve corridas de B');
select is((select count(*)::int from public.processing_jobs where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve jobs de B');
select is((select count(*)::int from public.processing_events where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve eventos de B');
select is((select count(*)::int from public.video_frames where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve fotogramas de B');
select is((select count(*)::int from public.observations where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve observaciones de B');
select is((select count(*)::int from public.observation_validations where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve validaciones de B');
select is((select count(*)::int from public.observations_with_status where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0, 'user A no ve observaciones en vista de B');

-- Inserción en Org B denegada en todas las tablas
select throws_ok($$insert into public.organizations (name, slug) values ('X', 'x-slug')$$, '42501', null, 'user A no puede insertar organizations');
select throws_ok($$insert into public.organization_members (org_id, user_id, role) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '11111111-1111-1111-1111-111111111111', 'admin')$$, '42501', null, 'user A no puede sumarse a org B');
select throws_ok($$insert into public.routes (org_id, code, name) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'X1', 'X1')$$, '42501', null, 'user A no puede insertar rutas en B');
select throws_ok($$insert into public.surveys (org_id, route_id, direction, survey_date) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '33333333-3333-3333-3333-333333333332', 'ascendente', '2026-12-01')$$, '42501', null, 'user A no puede insertar relevamientos en B');
select throws_ok($$insert into public.surveys (org_id, route_id, direction, survey_date) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '33333333-3333-3333-3333-333333333332', 'ascendente', '2026-12-01')$$, '42501', null, 'user A no puede enlazar ruta de B en org A');
select throws_ok($$insert into public.survey_videos (org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '44444444-4444-4444-4444-444444444442', 9, 'b/x.mp4', 'x.mp4', 100)$$, '42501', null, 'user A no puede insertar videos en B');
select throws_ok($$insert into public.survey_videos (org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '44444444-4444-4444-4444-444444444442', 9, 'a/x.mp4', 'x.mp4', 100)$$, '42501', null, 'user A no puede insertar video en relevamiento de B');
select throws_ok($$insert into public.processing_runs (org_id, survey_id, video_id, pipeline_version, model_name, model_version, idempotency_key) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '44444444-4444-4444-4444-444444444442', '55555555-5555-5555-5555-555555555552', '1.0', 'mock', '0.1', 'k-b')$$, '42501', null, 'user A no puede insertar corridas en B');
select throws_ok($$insert into public.processing_jobs (org_id, run_id, video_id, job_type, segment_index, idempotency_key) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '66666666-6666-6666-6666-666666666662', '55555555-5555-5555-5555-555555555552', 'process_video', 1, 'jk-b')$$, '42501', null, 'user A no puede insertar jobs en B');
select throws_ok($$insert into public.processing_events (org_id, run_id, to_status) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '66666666-6666-6666-6666-666666666662', 'en_cola')$$, '42501', null, 'user A no puede insertar eventos en B');
select throws_ok($$insert into public.video_frames (org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '44444444-4444-4444-4444-444444444442', '55555555-5555-5555-5555-555555555552', '66666666-6666-6666-6666-666666666662', 99, 1000, 1000, 'f', 's')$$, '42501', null, 'user A no puede insertar fotogramas en B');
select throws_ok($$insert into public.observations (org_id, survey_id, video_id, run_id, frame_id, detection_index, indicator_group, class_code, confidence, bbox, model_name, model_version) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '44444444-4444-4444-4444-444444444442', '55555555-5555-5555-5555-555555555552', '66666666-6666-6666-6666-666666666662', '88888888-8888-8888-8888-888888888882', 9, 'baches', 'bache', 0.9, '{}', 'mock', '0.1')$$, '42501', null, 'user A no puede insertar observaciones en B');
select throws_ok($$insert into public.observation_validations (org_id, observation_id, decision, validated_by) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '99999999-9999-9999-9999-999999999992', 'confirmado', '11111111-1111-1111-1111-111111111111')$$, '42501', null, 'user A no puede insertar validaciones en B');
select throws_ok($$insert into public.observation_validations (org_id, observation_id, decision, validated_by) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '99999999-9999-9999-9999-999999999992', 'confirmado', '11111111-1111-1111-1111-111111111111')$$, '42501', null, 'user A no puede validar observación de B bajo org A');

-- Modificación y borrado sobre datos de Org B (0 filas afectadas o denegado por permisos)
select is_empty($$update public.routes set name = 'Hack' where id = '33333333-3333-3333-3333-333333333332' returning id$$, 'user A no puede modificar rutas de B');
select is_empty($$update public.surveys set camera_model = 'Hack' where id = '44444444-4444-4444-4444-444444444442' returning id$$, 'user A no puede modificar relevamientos de B');
select is_empty($$update public.survey_videos set upload_status = 'failed' where id = '55555555-5555-5555-5555-555555555552' returning id$$, 'user A no puede modificar videos de B');
select throws_ok($$update public.organizations set name = 'Hack' where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'$$, '42501', null, 'user A no puede modificar organizations');
select throws_ok($$update public.organization_members set role = 'viewer' where org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'$$, '42501', null, 'user A no puede modificar miembros de B');
select throws_ok($$update public.processing_runs set status = 'cancelado' where id = '66666666-6666-6666-6666-666666666662'$$, '42501', null, 'user A no puede modificar corridas de B');
select throws_ok($$update public.processing_jobs set status = 'cancelled' where id = '77777777-7777-7777-7777-777777777772'$$, '42501', null, 'user A no puede modificar jobs de B');
select throws_ok($$update public.video_frames set blur_score = 0 where id = '88888888-8888-8888-8888-888888888882'$$, '42501', null, 'user A no puede modificar fotogramas de B');
select throws_ok($$delete from public.routes where id = '33333333-3333-3333-3333-333333333332'$$, '42501', null, 'user A no puede borrar rutas de B');
select throws_ok($$delete from public.surveys where id = '44444444-4444-4444-4444-444444444442'$$, '42501', null, 'user A no puede borrar relevamientos de B');

-- ---------------------------------------------------------------------------
-- 2. Inmutabilidad append-only en observations, observation_validations y processing_events
-- ---------------------------------------------------------------------------
select throws_ok($$update public.observations set class_code = 'bache' where id = '99999999-9999-9999-9999-999999999991'$$, null, null, 'user A dueño no puede UPDATE observations');
select throws_ok($$delete from public.observations where id = '99999999-9999-9999-9999-999999999991'$$, null, null, 'user A dueño no puede DELETE observations');
select throws_ok($$update public.processing_events set message = 'hack' where id = 'aaaa1111-1111-1111-1111-111111111111'$$, null, null, 'user A dueño no puede UPDATE processing_events');
select throws_ok($$delete from public.processing_events where id = 'aaaa1111-1111-1111-1111-111111111111'$$, null, null, 'user A dueño no puede DELETE processing_events');

-- ---------------------------------------------------------------------------
-- 3. Inmutabilidad de survey_videos (dueño no puede borrar ni alterar sha256/storage_path)
-- ---------------------------------------------------------------------------
select throws_ok($$delete from public.survey_videos where id = '55555555-5555-5555-5555-555555555551'$$, null, null, 'user A dueño no puede borrar su survey_video');
select throws_ok($$update public.survey_videos set sha256 = 'otro-hash' where id = '55555555-5555-5555-5555-555555555551'$$, null, null, 'user A dueño no puede cambiar sha256 ya fijado');
select throws_ok($$update public.survey_videos set storage_path = 'otro/path.mp4' where id = '55555555-5555-5555-5555-555555555551'$$, null, null, 'user A dueño no puede cambiar storage_path');
select throws_ok($$update public.survey_videos set original_filename = 'otro.mp4' where id = '55555555-5555-5555-5555-555555555551'$$, null, null, 'user A dueño no puede cambiar original_filename');
-- Auditoría A-01: la duración la escribe el worker (probe); el cliente solo marca el fin de la subida.
select lives_ok($$update public.survey_videos set upload_status = 'uploaded' where id = '55555555-5555-5555-5555-555555555553'$$, 'user A puede completar estado y duración al terminar la carga');

-- ---------------------------------------------------------------------------
-- 4. Vista observations_with_status: "detectado_por_ia" y última validación
-- ---------------------------------------------------------------------------
select is(
  (select validation_status from public.observations_with_status where id = '99999999-9999-9999-9999-999999999991'),
  'detectado_por_ia',
  'sin validaciones devuelve detectado_por_ia'
);
select is(
  (select effective_class_code from public.observations_with_status where id = '99999999-9999-9999-9999-999999999991'),
  'fisura_longitudinal',
  'sin validaciones mantiene clase de IA'
);

-- Primera validación: corregido a bache / alta
-- Auditoría A-02: las validaciones ya no se insertan directo como usuario; el servidor fija validated_at.
reset role;
set local role service_role;
insert into public.observation_validations (id, org_id, observation_id, decision, validated_class_code, validated_severity, technical_note, validated_by, validated_at)
values ('aaaa2222-2222-2222-2222-222222222221', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '99999999-9999-9999-9999-999999999991', 'corregido', 'bache', 'alta', 'Primera revisión', '11111111-1111-1111-1111-111111111111', now() - interval '5 minutes');
reset role;
set local role authenticated;

select is(
  (select validation_status from public.observations_with_status where id = '99999999-9999-9999-9999-999999999991'),
  'corregido',
  'primera validación cambia estado en vista a corregido'
);

-- El dueño tampoco puede modificar ni borrar su propia validación
select throws_ok($$update public.observation_validations set technical_note = 'edit' where id = 'aaaa2222-2222-2222-2222-222222222221'$$, null, null, 'user A dueño no puede UPDATE observation_validations');
select throws_ok($$delete from public.observation_validations where id = 'aaaa2222-2222-2222-2222-222222222221'$$, null, null, 'user A dueño no puede DELETE observation_validations');

-- Segunda validación más reciente: confirmado con severidad media
-- Auditoría A-02: las validaciones ya no se insertan directo como usuario; el servidor fija validated_at.
reset role;
set local role service_role;
insert into public.observation_validations (id, org_id, observation_id, decision, validated_class_code, validated_severity, technical_note, validated_by, validated_at)
values ('aaaa2222-2222-2222-2222-222222222222', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '99999999-9999-9999-9999-999999999991', 'confirmado', 'bache', 'media', 'Revisión final', '11111111-1111-1111-1111-111111111111', now());
reset role;
set local role authenticated;

select is((select count(*)::int from public.observations_with_status where id = '99999999-9999-9999-9999-999999999991'), 1, 'vista devuelve una sola fila por observación');
select is((select validation_status from public.observations_with_status where id = '99999999-9999-9999-9999-999999999991'), 'confirmado', 'vista devuelve la última decisión profesional');
select is((select effective_class_code from public.observations_with_status where id = '99999999-9999-9999-9999-999999999991'), 'bache', 'vista devuelve la clase validada más reciente');
select is((select effective_severity from public.observations_with_status where id = '99999999-9999-9999-9999-999999999991'), 'media', 'vista devuelve la severidad validada más reciente');
select is((select technical_note from public.observations_with_status where id = '99999999-9999-9999-9999-999999999991'), 'Revisión final', 'vista devuelve la nota técnica más reciente');
select is((select class_code from public.observations where id = '99999999-9999-9999-9999-999999999991'), 'fisura_longitudinal', 'detección original de IA nunca se sobrescribe');

-- También verificamos con service_role que los triggers impiden UPDATE/DELETE
reset role;
set local role service_role;

select throws_ok($$update public.observations set class_code = 'bache' where id = '99999999-9999-9999-9999-999999999991'$$, 'P0001', null, 'service_role tampoco puede UPDATE observations');
select throws_ok($$delete from public.observations where id = '99999999-9999-9999-9999-999999999991'$$, 'P0001', null, 'service_role tampoco puede DELETE observations');
select throws_ok($$update public.observation_validations set decision = 'rechazado' where id = 'aaaa2222-2222-2222-2222-222222222222'$$, 'P0001', null, 'service_role tampoco puede UPDATE observation_validations');
select throws_ok($$delete from public.observation_validations where id = 'aaaa2222-2222-2222-2222-222222222222'$$, 'P0001', null, 'service_role tampoco puede DELETE observation_validations');
select throws_ok($$update public.processing_events set to_status = 'finalizado' where id = 'aaaa1111-1111-1111-1111-111111111111'$$, 'P0001', null, 'service_role tampoco puede UPDATE processing_events');
select throws_ok($$delete from public.processing_events where id = 'aaaa1111-1111-1111-1111-111111111111'$$, 'P0001', null, 'service_role tampoco puede DELETE processing_events');
select throws_ok($$delete from public.survey_videos where id = '55555555-5555-5555-5555-555555555551'$$, 'P0001', null, 'service_role tampoco puede DELETE survey_videos');
select throws_ok($$update public.survey_videos set sha256 = 'hack' where id = '55555555-5555-5555-5555-555555555551'$$, 'P0001', null, 'service_role tampoco puede cambiar sha256 ya fijado');
select throws_ok($$update public.survey_videos set storage_path = 'hack' where id = '55555555-5555-5555-5555-555555555551'$$, 'P0001', null, 'service_role tampoco puede cambiar storage_path');

reset role;
select * from finish();
rollback;
