-- Corridas simuladas (mock) solo por service_role (tests y scripts). Decisión del usuario
-- 2026-12-10: ningún usuario autenticado puede crearlas, ni por la API ni por la base.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(12);

do $$
declare
  v_org uuid := 'a1800000-0000-4000-8000-0000000000a1';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    ('a1800000-0000-4000-8000-0000000000b1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm_admin@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('a1800000-0000-4000-8000-0000000000b2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm_op@test.local', 'x', now(), now(), now(), '', '', '', '');
  insert into public.organizations (id, name, slug) values (v_org, 'Mock Org', 'mock-org');
  insert into public.organization_members (org_id, user_id, role) values
    (v_org, 'a1800000-0000-4000-8000-0000000000b1', 'admin'),
    (v_org, 'a1800000-0000-4000-8000-0000000000b2', 'operator');
  insert into public.routes (id, org_id, code, name) values ('a1800000-0000-4000-8000-0000000000c1', v_org, 'M-R', 'Ruta M');
  insert into public.surveys (id, org_id, route_id, direction, survey_date) values
    ('a1800000-0000-4000-8000-0000000000d1', v_org, 'a1800000-0000-4000-8000-0000000000c1', 'ascendente', '2026-12-01'),
    ('a1800000-0000-4000-8000-0000000000d2', v_org, 'a1800000-0000-4000-8000-0000000000c1', 'ascendente', '2026-12-02');
  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, upload_status) values
    ('a1800000-0000-4000-8000-0000000000e1', v_org, 'a1800000-0000-4000-8000-0000000000d1', 1, 'm/a.mp4', 'a.mp4', 10, 'uploaded'),
    ('a1800000-0000-4000-8000-0000000000e2', v_org, 'a1800000-0000-4000-8000-0000000000d2', 1, 'm/b.mp4', 'b.mp4', 10, 'uploaded');
end;
$$;


create function public.zz_t18_definer_insert_mock() returns void
language sql security definer set search_path = public as $f$
  insert into public.processing_runs (org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key)
  values ('a1800000-0000-4000-8000-0000000000a1', 'a1800000-0000-4000-8000-0000000000d1', 'a1800000-0000-4000-8000-0000000000e1', '1.0', 'mock', '8', 'simulated', 'x-definer');
$f$;
grant execute on function public.zz_t18_definer_insert_mock() to authenticated;

-- ----------------------------------------------------------------- usuarios autenticados
set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'a1800000-0000-4000-8000-0000000000b1', true);

select throws_like(
  $$select * from public.start_survey_processing('a1800000-0000-4000-8000-0000000000d1'::uuid, 'mock', '0.1.0', '1.0')$$,
  '%simulad%service_role%',
  'admin autenticado no crea corridas mock con start_survey_processing'
);
select throws_like(
  $$select * from public.reprocess_survey_video('a1800000-0000-4000-8000-0000000000e1'::uuid, 'mock', '0.2.0', '1.0')$$,
  '%simulad%service_role%',
  'admin autenticado no crea corridas mock con reprocess_survey_video'
);

select set_config('request.jwt.claim.sub', 'a1800000-0000-4000-8000-0000000000b2', true);
select throws_like(
  $$select * from public.start_survey_processing('a1800000-0000-4000-8000-0000000000d1'::uuid, 'mock', '0.1.0', '1.0')$$,
  '%simulad%service_role%',
  'operador autenticado no crea corridas mock'
);
select is(
  (select model_name from public.start_survey_processing('a1800000-0000-4000-8000-0000000000d1'::uuid) limit 1),
  'rfdetr-small-rdd2022',
  'sin modelo explícito, start_survey_processing usa el modelo real (nunca mock)'
);
select is(
  (select is_simulated from public.reprocess_survey_video('a1800000-0000-4000-8000-0000000000e1'::uuid, 'rfdetr-small-rdd2022', '0.2.0', '1.0')),
  false,
  'el operador sí reprocesa con un modelo real'
);
select throws_ok(
  $$insert into public.processing_runs (org_id, survey_id, video_id, pipeline_version, model_name, model_version, idempotency_key)
    values ('a1800000-0000-4000-8000-0000000000a1', 'a1800000-0000-4000-8000-0000000000d1', 'a1800000-0000-4000-8000-0000000000e1', '1.0', 'mock', '9', 'x-direct')$$,
  '42501', null,
  'INSERT directo de una corrida mock (PostgREST) está prohibido'
);
select ok(
  not has_table_privilege('authenticated', 'public.processing_runs', 'UPDATE'),
  'authenticated no puede convertir una corrida existente en mock'
);
reset role;

-- Aunque una función SECURITY DEFINER inserte, el trigger rechaza la corrida mock si la
-- sesión es de un usuario autenticado.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1800000-0000-4000-8000-0000000000b1', true);
select throws_like(
  $$select public.zz_t18_definer_insert_mock()$$,
  '%simulad%service_role%',
  'el trigger frena una corrida mock creada desde la sesión de un usuario autenticado'
);
reset role;

-- ----------------------------------------------------------------- service_role (scripts)
set local role service_role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);
select is(
  (select model_name from public.start_survey_processing('a1800000-0000-4000-8000-0000000000d2'::uuid, 'mock', '0.1.0', '1.0') limit 1),
  'mock',
  'service_role crea corridas mock con start_survey_processing'
);
select is(
  (select is_simulated from public.reprocess_survey_video('a1800000-0000-4000-8000-0000000000e2'::uuid, 'mock', '0.3.0', '1.0')),
  true,
  'service_role crea corridas mock con reprocess_survey_video'
);
reset role;
select set_config('request.jwt.claim.role', '', true);

-- ----------------------------------------------------------------- conexión directa (worker, tests)
select lives_ok(
  $$insert into public.processing_runs (org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key)
    values ('a1800000-0000-4000-8000-0000000000a1', 'a1800000-0000-4000-8000-0000000000d2', 'a1800000-0000-4000-8000-0000000000e2', '1.0', 'mock', '9', 'simulated', 'x-postgres')$$,
  'una conexión directa como postgres (tests, scripts) puede crear corridas mock'
);
select is(
  (select count(*)::int from public.processing_runs where org_id = 'a1800000-0000-4000-8000-0000000000a1' and model_name = 'mock'),
  3,
  'solo existen las corridas mock creadas por service_role o postgres'
);

select * from finish();
rollback;
