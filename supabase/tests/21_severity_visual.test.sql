-- Severidad visual (reemplaza M-11): la severidad es solo la que asigna el ingeniero.
-- Se guarda como etiqueta para un futuro modelo y alimenta el índice por tramo.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(12);

do $$
declare
  v_org uuid := 'b2100000-0000-4000-8000-0000000000a1';
  v_orgb uuid := 'b2100000-0000-4000-8000-0000000000b1';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    ('b2100000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b21_val@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('b2100000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b21_otro@test.local', 'x', now(), now(), now(), '', '', '', '');
  insert into public.organizations (id, name, slug) values (v_org, 'B21', 'b21'), (v_orgb, 'B21 otra', 'b21-otra');
  insert into public.organization_members (org_id, user_id, role) values
    (v_org, 'b2100000-0000-4000-8000-000000000001', 'validator'),
    (v_orgb, 'b2100000-0000-4000-8000-000000000002', 'validator');
  insert into public.routes (id, org_id, code, name, axis_geom) values
    ('b2100000-0000-4000-8000-00000000a0a1', v_org, 'B21-R', 'Ruta', extensions.ST_GeomFromText('LINESTRING(-64.0 -31.0, -64.0 -31.1)', 4326));
  insert into public.surveys (id, org_id, route_id, direction, survey_date) values
    ('b2100000-0000-4000-8000-00000005a001', v_org, 'b2100000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-04-01');
  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status) values
    ('b2100000-0000-4000-8000-00000007a001', v_org, 'b2100000-0000-4000-8000-00000005a001', 1, v_org || '/s/v/o.mp4', 'o.mp4', 10, repeat('4', 64), 'uploaded');
  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    ('b2100000-0000-4000-8000-00000009a001', v_org, 'b2100000-0000-4000-8000-00000005a001', 'b2100000-0000-4000-8000-00000007a001', '1.0', 'rfdetr', '0.1.0', 'internal_review', 'b21-run', 'revision_pendiente');
  insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256, width, height) values
    ('b2100000-0000-4000-8000-0000000fa001', v_org, 'b2100000-0000-4000-8000-00000005a001', 'b2100000-0000-4000-8000-00000007a001', 'b2100000-0000-4000-8000-00000009a001', 0, 0, 0, 'org/f.jpg', repeat('5', 64), 1920, 1080);
  -- 5 detecciones. Todas traen una severidad vieja «sugerida» por confianza (datos previos).
  insert into public.observations (id, org_id, survey_id, video_id, run_id, frame_id, detection_index, indicator_group, class_code, proposed_severity, confidence, bbox, chainage_km, chainage_start_km, chainage_end_km, model_name, model_version)
  select ('b2100000-0000-4000-8000-0000000ba00' || n)::uuid, v_org, 'b2100000-0000-4000-8000-00000005a001', 'b2100000-0000-4000-8000-00000007a001',
         'b2100000-0000-4000-8000-00000009a001', 'b2100000-0000-4000-8000-0000000fa001', n, 'baches', 'bache', 'alta', 0.95,
         '{"x1":10,"y1":20,"x2":110,"y2":80}', km, km, km + 0.004, 'rfdetr', '0.1.0'
  from (values (1, 1.020), (2, 1.050), (3, 1.110), (4, 1.150), (5, 1.180)) as t(n, km);
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'b2100000-0000-4000-8000-000000000001', true);

select is((select effective_severity from public.observations_with_status where id = 'b2100000-0000-4000-8000-0000000ba001'), null,
          'sin validar no hay severidad (la del modelo no cuenta)');

select lives_ok($$select public.validate_observation('b2100000-0000-4000-8000-0000000ba001'::uuid, 'confirmado', null, 'media')$$, 'confirma con severidad media');
select lives_ok($$select public.validate_observation('b2100000-0000-4000-8000-0000000ba002'::uuid, 'confirmado')$$, 'confirma sin severidad (es opcional)');
select lives_ok($$select public.validate_observation('b2100000-0000-4000-8000-0000000ba003'::uuid, 'corregido', 'piel_de_cocodrilo', 'alta')$$, 'corrige con severidad alta');
select lives_ok($$select public.validate_observation('b2100000-0000-4000-8000-0000000ba004'::uuid, 'rechazado')$$, 'rechaza');
select lives_ok($$select public.close_run_review('b2100000-0000-4000-8000-00000009a001'::uuid)$$, 'cierra: la 5 queda No revisado');

select is((select effective_severity from public.observations_with_status where id = 'b2100000-0000-4000-8000-0000000ba001'), 'media', 'severidad asignada por el ingeniero');
select is((select effective_severity from public.observations_with_status where id = 'b2100000-0000-4000-8000-0000000ba002'), null, 'confirmada sin severidad: queda vacía, no la del modelo');

-- Etiquetas para un futuro modelo de severidad: solo confirmadas/corregidas con severidad asignada.
select results_eq(
  $$select observation_id::text, class_code, severity from public.severity_labels order by observation_id$$,
  $$values ('b2100000-0000-4000-8000-0000000ba001', 'bache', 'media'), ('b2100000-0000-4000-8000-0000000ba003', 'piel_de_cocodrilo', 'alta')$$,
  'severity_labels: clase efectiva y severidad asignada');
select is((select frame_storage_path || ' ' || (bbox->>'x2') from public.severity_labels where observation_id = 'b2100000-0000-4000-8000-0000000ba001'), 'org/f.jpg 110',
          'severity_labels: trae fotograma y caja para entrenar');

-- Índice por tramo: el RPC de la línea de tiempo devuelve las validadas (confirmadas o corregidas).
select results_eq(
  $$select e->>'id', e->>'effective_severity', (e->>'chainage_end_km')::numeric
    from jsonb_array_elements(public.get_route_timeline_data('b2100000-0000-4000-8000-00000000a0a1'::uuid, 'ascendente', 100)->'validated_observations') e
    order by e->>'id'$$,
  $$values ('b2100000-0000-4000-8000-0000000ba001', 'media', 1.024::numeric), ('b2100000-0000-4000-8000-0000000ba002', null, 1.054::numeric), ('b2100000-0000-4000-8000-0000000ba003', 'alta', 1.114::numeric)$$,
  'línea de tiempo: solo validadas confirmadas o corregidas, con severidad y extensión');

select set_config('request.jwt.claim.sub', 'b2100000-0000-4000-8000-000000000002', true);
select is((select count(*)::int from public.severity_labels), 0, 'severity_labels respeta la organización');

select * from finish();
rollback;
