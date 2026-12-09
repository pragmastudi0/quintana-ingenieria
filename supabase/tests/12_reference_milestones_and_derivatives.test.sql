begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(16);

do $$
declare
  v_org_a uuid := '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := '7bbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_admin_a uuid := '71111111-1111-1111-1111-111111111111';
  v_admin_b uuid := '72222222-2222-2222-2222-222222222222';
  v_route_a uuid := '74444444-4444-4444-4444-444444444441';
  v_survey_a uuid := '75555555-5555-5555-5555-555555555551';
  v_video_a uuid := '76666666-6666-6666-6666-666666666661';
  v_run_a uuid := '77777777-7777-7777-7777-777777777761';
  v_frame_a uuid := '78888888-8888-8888-8888-888888888861';
  v_obs_a uuid := '79999999-9999-9999-9999-999999999961';
  v_cal1 public.survey_chainage_calibrations%rowtype;
  v_cal2 public.survey_chainage_calibrations%rowtype;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_admin_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ref_admin_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_admin_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ref_admin_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'Ref Org A', 'ref-org-a'),
    (v_org_b, 'Ref Org B', 'ref-org-b');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_admin_a, 'admin'),
    (v_org_b, v_admin_b, 'admin');

  insert into public.routes (id, org_id, code, name) values
    (v_route_a, v_org_a, 'RP-34-REF', 'Ruta Mojones Referencia');

  insert into public.surveys (id, org_id, route_id, direction, survey_date, created_by) values
    (v_survey_a, v_org_a, v_route_a, 'ascendente', '2026-08-01', v_admin_a);

  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status, uploaded_by) values
    (v_video_a, v_org_a, v_survey_a, 1, 'org/s/ref.mp4', 'ref.mp4', 4096, repeat('1', 64), 'uploaded', v_admin_a);

  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    (v_run_a, v_org_a, v_survey_a, v_video_a, '1.0', 'rfdetr', '0.1.0', 'verified', 'ref-run-key', 'revision_pendiente');

  insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256, is_uploaded_evidence, chainage_km, position_confidence) values
    (v_frame_a, v_org_a, v_survey_a, v_video_a, v_run_a, 5000, 5000, 5000, 'org/s/f5.jpg', repeat('2', 64), true, 10.000, 'C');

  insert into public.observations (id, org_id, survey_id, video_id, run_id, frame_id, detection_index, indicator_group, class_code, confidence, bbox, chainage_km, position_confidence, model_name, model_version) values
    (v_obs_a, v_org_a, v_survey_a, v_video_a, v_run_a, v_frame_a, 0, 'fisuras', 'fisura_longitudinal', 0.88, '{}'::jsonb, 10.000, 'C', 'rfdetr', '0.1.0');

  insert into public.video_derivatives (org_id, survey_id, run_id, source_video_id, source_sha256, storage_path, sha256, file_size_bytes, width, height, crf) values
    (v_org_a, v_survey_a, v_run_a, v_video_a, repeat('1', 64), '7aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/s/run/labeled.mp4', repeat('7', 64), 1024, 1920, 1080, 22);
end;
$$;

-- 1. Usuario Org A guarda v1 (1 mojón) y luego v2 (2 mojones) vía RPC
set local role authenticated;
select set_config('request.jwt.claim.sub', '71111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

do $$
declare
  v_c1 public.survey_chainage_calibrations%rowtype;
  v_c2 public.survey_chainage_calibrations%rowtype;
begin
  select * into v_c1 from public.save_survey_chainage_calibration(
    '75555555-5555-5555-5555-555555555551'::uuid,
    'ascendente',
    '[{"slot":"A","km":89.0,"method":"video_time","video_time_seconds":12.5,"ahead_offset_meters":0,"snapshot_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]'::jsonb,
    1.0,
    0.0,
    null,
    true,
    0.05,
    50.0,
    '[]'::jsonb,
    null,
    '76666666-6666-6666-6666-666666666661'::uuid,
    false
  );

  select * into v_c2 from public.save_survey_chainage_calibration(
    '75555555-5555-5555-5555-555555555551'::uuid,
    'ascendente',
    '[{"slot":"A","km":89.0,"method":"video_time","video_time_seconds":12.5,"ahead_offset_meters":15.0,"snapshot_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},{"slot":"B","km":93.0,"method":"video_time","video_time_seconds":396.9,"ahead_offset_meters":0}]'::jsonb,
    1.012,
    0.0,
    -1.5,
    false,
    0.05,
    50.0,
    '[]'::jsonb,
    null,
    '76666666-6666-6666-6666-666666666661'::uuid,
    true
  );
end;
$$;

-- El worker (service_role) registra la progresiva recalculada en frame_chainage_versions
reset role;
insert into public.frame_chainage_versions (org_id, calibration_id, frame_id, chainage_km, position_confidence, is_extrapolated)
select org_id, id, '78888888-8888-8888-8888-888888888861'::uuid, 89.123, 'B', false
from public.survey_chainage_calibrations
where survey_id = '75555555-5555-5555-5555-555555555551' and is_active = true;

set local role authenticated;
select set_config('request.jwt.claim.sub', '71111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select count(*)::int from public.survey_chainage_calibrations where survey_id = '75555555-5555-5555-5555-555555555551'),
  2,
  'al cambiar mojones se conservan ambas versiones sin borrar v1'
);

select is(
  (select version from public.survey_chainage_calibrations where survey_id = '75555555-5555-5555-5555-555555555551' and is_active = true),
  2,
  'la versión v2 queda activa y v1 pasa a inactiva'
);

select is(
  (select calibration_mode from public.survey_chainage_calibrations where survey_id = '75555555-5555-5555-5555-555555555551' and is_active = true),
  'two_milestones',
  'la versión v2 se registra como two_milestones'
);

select is(
  (select count(*)::int from public.processing_jobs where run_id = '77777777-7777-7777-7777-777777777761' and job_type = 'recalculate_chainage'),
  1,
  'guardar v2 encola recalculate_chainage sobre corrida ya procesada'
);

select is(
  (select chainage_km::numeric from public.observations_map_view where id = '79999999-9999-9999-9999-999999999961'),
  89.123::numeric,
  'observations_map_view refleja la progresiva calibrada v2 sin mutar observations'
);

select is(
  (select chainage_km::numeric from public.observations where id = '79999999-9999-9999-9999-999999999961'),
  10.000::numeric,
  'observations original permanece inmutable con su progresiva inicial'
);

-- 2. Inmutabilidad estricta en mojones, frame_chainage_versions y video_derivatives
select throws_ok(
  $$update public.survey_reference_milestones set km = 99.0$$,
  null,
  null,
  'survey_reference_milestones bloquea UPDATE'
);
select throws_ok(
  $$delete from public.frame_chainage_versions$$,
  null,
  null,
  'frame_chainage_versions bloquea DELETE'
);
select throws_ok(
  $$update public.video_derivatives set sha256 = repeat('9', 64)$$,
  null,
  null,
  'video_derivatives bloquea UPDATE'
);
select throws_ok(
  $$delete from public.video_derivatives$$,
  null,
  null,
  'video_derivatives bloquea DELETE'
);

-- 3. RLS multi-organización (Org B no ve calibraciones ni derivados de Org A)
select set_config('request.jwt.claim.sub', '72222222-2222-2222-2222-222222222222', true);

select is((select count(*)::int from public.survey_chainage_calibrations), 0, 'Org B ve 0 calibraciones de Org A');
select is((select count(*)::int from public.survey_reference_milestones), 0, 'Org B ve 0 mojones de referencia de Org A');
select is((select count(*)::int from public.frame_chainage_versions), 0, 'Org B ve 0 versiones de progresiva de Org A');
select is((select count(*)::int from public.video_derivatives), 0, 'Org B ve 0 videos derivados de Org A');

-- 4. Verificación pública de hash del video derivado como anon (solo 5 claves públicas)
set local role anon;
select is(
  public.verify_evidence_hash(repeat('7', 64))->>'entity_type',
  'video_derivado',
  'anon reconoce hash de video derivado'
);
select is(
  (select coalesce(array_agg(k order by k), '{}'::text[]) from jsonb_object_keys(public.verify_evidence_hash(repeat('7', 64))) as k),
  array['entity_type', 'found', 'recorded_at', 'sha256', 'version_number'],
  'verify_evidence_hash sobre video derivado expone solo las 5 claves públicas'
);

select * from finish();
rollback;
