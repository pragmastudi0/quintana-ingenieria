-- Auditoría 2026-12-10 — Tanda 4, B-05: aprobar la licencia de una corrida exige un motivo y
-- deja registro de quién, cuándo y por qué.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(12);

do $$
declare
  v_org uuid := 'a1700000-0000-4000-8000-0000000000a1';
  v_admin uuid := 'a1700000-0000-4000-8000-0000000000b1';
  v_op uuid := 'a1700000-0000-4000-8000-0000000000b2';
  v_survey uuid := 'a1700000-0000-4000-8000-0000000000d1';
  v_video uuid := 'a1700000-0000-4000-8000-0000000000e1';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_admin, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't4_admin@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_op, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't4_op@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values (v_org, 'T4 Org', 't4-org');
  insert into public.organization_members (org_id, user_id, role) values
    (v_org, v_admin, 'admin'),
    (v_org, v_op, 'operator');
  insert into public.routes (id, org_id, code, name) values
    ('a1700000-0000-4000-8000-0000000000c1', v_org, 'T4-R', 'Ruta T4');
  insert into public.surveys (id, org_id, route_id, direction, survey_date, created_by)
    values (v_survey, v_org, 'a1700000-0000-4000-8000-0000000000c1', 'ascendente', '2026-12-01', v_op);
  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status, uploaded_by)
    values (v_video, v_org, v_survey, 1, 'org/t4/a.mp4', 'a.mp4', 10, repeat('a', 64), 'uploaded', v_op);
  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    ('a1700000-0000-4000-8000-0000000000f1', v_org, v_survey, v_video, '1.0', 'rfdetr-small-rdd2022', '0.1.0-rdd2022', 'internal_review', 't4-run', 'revision_pendiente');
end;
$$;

select hasnt_function(
  'public', 'set_run_license_status', array['uuid', 'text'],
  'B-05: ya no existe la versión sin motivo'
);
select has_function(
  'public', 'set_run_license_status', array['uuid', 'text', 'text'],
  'B-05: set_run_license_status(corrida, estado, motivo)'
);

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);

-- Operador: nunca aprueba.
select set_config('request.jwt.claim.sub', 'a1700000-0000-4000-8000-0000000000b2', true);
select throws_ok(
  $$select public.set_run_license_status('a1700000-0000-4000-8000-0000000000f1'::uuid, 'verified', 'Revisión legal completa del dataset')$$,
  'P0001', null,
  'B-05: un operador no aprueba licencias'
);

-- Administrador: el motivo es obligatorio.
select set_config('request.jwt.claim.sub', 'a1700000-0000-4000-8000-0000000000b1', true);
select throws_like(
  $$select public.set_run_license_status('a1700000-0000-4000-8000-0000000000f1'::uuid, 'verified', null)$$,
  '%motivo%',
  'B-05: sin motivo no se aprueba'
);
select throws_like(
  $$select public.set_run_license_status('a1700000-0000-4000-8000-0000000000f1'::uuid, 'verified', '   ')$$,
  '%motivo%',
  'B-05: un motivo en blanco no cuenta'
);
select throws_like(
  $$select public.set_run_license_status('a1700000-0000-4000-8000-0000000000f1'::uuid, 'verified', 'ok')$$,
  '%motivo%',
  'B-05: un motivo de menos de 10 caracteres no alcanza'
);

select is(
  (select license_status from public.set_run_license_status(
    'a1700000-0000-4000-8000-0000000000f1'::uuid, 'verified',
    'Dictamen legal 12/2026: pesos RDD2022 aptos para uso interno'
  )),
  'verified',
  'B-05: el administrador aprueba con motivo'
);

reset role;

-- Registro de quién, cuándo y por qué.
select is(
  (select count(*)::int from public.processing_events
   where run_id = 'a1700000-0000-4000-8000-0000000000f1'
     and metadata ->> 'kind' = 'license_status_change'),
  1,
  'B-05: queda un evento de cambio de licencia'
);
select is(
  (select metadata ->> 'reason' from public.processing_events
   where run_id = 'a1700000-0000-4000-8000-0000000000f1'
     and metadata ->> 'kind' = 'license_status_change'),
  'Dictamen legal 12/2026: pesos RDD2022 aptos para uso interno',
  'B-05: el evento guarda el motivo'
);
select is(
  (select metadata ->> 'actor_id' from public.processing_events
   where run_id = 'a1700000-0000-4000-8000-0000000000f1'
     and metadata ->> 'kind' = 'license_status_change'),
  'a1700000-0000-4000-8000-0000000000b1',
  'B-05: el evento guarda quién aprobó'
);
select is(
  (select (metadata ->> 'from_license') || '>' || (metadata ->> 'to_license') from public.processing_events
   where run_id = 'a1700000-0000-4000-8000-0000000000f1'
     and metadata ->> 'kind' = 'license_status_change'),
  'internal_review>verified',
  'B-05: el evento guarda el estado anterior y el nuevo'
);
select ok(
  (select created_at is not null from public.processing_events
   where run_id = 'a1700000-0000-4000-8000-0000000000f1'
     and metadata ->> 'kind' = 'license_status_change'),
  'B-05: el evento guarda cuándo'
);

select * from finish();
rollback;
