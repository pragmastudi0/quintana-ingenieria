begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(15);

do $$
declare
  v_org_a uuid := '5aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := '5bbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_admin_a uuid := '51111111-1111-1111-1111-111111111111';
  v_client_a uuid := '52222222-2222-2222-2222-222222222222';
  v_admin_b uuid := '53333333-3333-3333-3333-333333333333';
  v_route_a uuid := '54444444-4444-4444-4444-444444444441';
  v_survey_a uuid := '55555555-5555-5555-5555-555555555551';
  v_video_a uuid := '56666666-6666-6666-6666-666666666661';
  v_run_real uuid := '57777777-7777-7777-7777-777777777761';
  v_frame_a uuid := '58888888-8888-8888-8888-888888888861';
  v_rep_real uuid := '59999999-9999-9999-9999-999999999901';
  v_rep_sim uuid := '59999999-9999-9999-9999-999999999902';
  v_rep_private uuid := '59999999-9999-9999-9999-999999999903';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_admin_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rep_admin_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_client_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rep_client_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_admin_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rep_admin_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'Report Org A', 'rep-org-a'),
    (v_org_b, 'Report Org B', 'rep-org-b');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_admin_a, 'admin'),
    (v_org_a, v_client_a, 'client_reader'),
    (v_org_b, v_admin_b, 'admin');

  insert into public.routes (id, org_id, code, name) values
    (v_route_a, v_org_a, 'RP-REP', 'Ruta Informes');

  insert into public.surveys (id, org_id, route_id, direction, survey_date, created_by) values
    (v_survey_a, v_org_a, v_route_a, 'ascendente', '2026-04-01', v_admin_a);

  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status, uploaded_by) values
    (v_video_a, v_org_a, v_survey_a, 1, 'org/s/orig.mov', 'orig.mov', 2048, repeat('1', 64), 'uploaded', v_admin_a);

  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    (v_run_real, v_org_a, v_survey_a, v_video_a, '1.0', 'rfdetr', '0.1.0', 'verified', 'rep-real-key', 'finalizado');

  insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256, is_uploaded_evidence, chainage_km, position_confidence) values
    (v_frame_a, v_org_a, v_survey_a, v_video_a, v_run_real, 1000, 1000, 1000, 'org/s/f.jpg', repeat('2', 64), true, 12.345, 'B');

  insert into public.reports (id, org_id, route_id, direction, date_from, date_to, title, client_name, scope_text, status, contains_simulated, created_by) values
    (v_rep_real, v_org_a, v_route_a, 'ascendente', '2026-01-01', '2026-06-01', 'Informe Emitible', 'Vialidad Cba', 'Tramo 1', 'borrador', false, v_admin_a),
    (v_rep_sim, v_org_a, v_route_a, 'ascendente', '2026-01-01', '2026-06-01', 'Informe Simulado', 'Vialidad Cba', 'Tramo 1', 'borrador', true, v_admin_a),
    (v_rep_private, v_org_a, v_route_a, 'ascendente', '2026-01-01', '2026-06-01', 'Borrador Privado', 'Vialidad Cba', 'Tramo 1', 'borrador', false, v_admin_a);
end;
$$;

-- 1. Admin Org A emite informe real v1 y lo comparte con client_reader
set local role authenticated;
select set_config('request.jwt.claim.sub', '51111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

-- Bloquear emisión si contiene simulados
-- Auditoría C-01: emit_report solo lo ejecuta el servidor (service_role) con el actor y el PDF guardado.
reset role;
set local role service_role;
insert into storage.objects (bucket_id, name) values
  ('survey-reports', '5aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/59999999-9999-9999-9999-999999999902/v1.pdf'),
  ('survey-reports', '5aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/59999999-9999-9999-9999-999999999901/v1.pdf');
select throws_ok(
  $$select public.emit_report('59999999-9999-9999-9999-999999999902'::uuid, '51111111-1111-1111-1111-111111111111'::uuid, '5aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/59999999-9999-9999-9999-999999999902/v1.pdf', repeat('9', 64), '{}'::jsonb)$$,
  null,
  null,
  'no se puede emitir un informe que contiene resultados simulados'
);

do $$
begin
  perform public.emit_report('59999999-9999-9999-9999-999999999901'::uuid, '51111111-1111-1111-1111-111111111111'::uuid, '5aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/59999999-9999-9999-9999-999999999901/v1.pdf', repeat('3', 64), '{}'::jsonb);
end;
$$;
reset role;
set local role authenticated;
do $$
begin
  perform public.share_report_with_email('59999999-9999-9999-9999-999999999901'::uuid, 'rep_client_a@test.local');
end;
$$;

select is(
  (select version_number from public.reports where id = '59999999-9999-9999-9999-999999999901'),
  1,
  'informe emitido recibe version_number = 1'
);

-- Informe emitido es estrictamente inmutable ante UPDATE y DELETE
select throws_ok(
  $$update public.reports set title = 'Alterado' where id = '59999999-9999-9999-9999-999999999901'$$,
  null,
  null,
  'informe emitido rechaza UPDATE'
);
select throws_ok(
  $$delete from public.reports where id = '59999999-9999-9999-9999-999999999901'$$,
  null,
  null,
  'informe emitido rechaza DELETE'
);

-- 2. Rol 'client_reader' ve SOLO el informe compartido y 0 datos operativos
select set_config('request.jwt.claim.sub', '52222222-2222-2222-2222-222222222222', true);

select is(
  (select count(*)::int from public.reports),
  1,
  'client_reader ve exclusivamente 1 informe compartido y oculta borradores privados'
);
select is(
  (select count(*)::int from public.routes),
  0,
  'client_reader ve 0 rutas operativas por RLS'
);
select is(
  (select count(*)::int from public.surveys),
  0,
  'client_reader ve 0 relevamientos operativos por RLS'
);
select is(
  (select count(*)::int from public.survey_videos),
  0,
  'client_reader ve 0 videos operativos por RLS'
);
select is(
  (select count(*)::int from public.video_frames),
  0,
  'client_reader ve 0 fotogramas operativos por RLS'
);
select throws_ok(
  $$insert into public.reports (org_id, route_id, direction, date_from, date_to, title, client_name, scope_text)
    values ('5aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '54444444-4444-4444-4444-444444444441', 'ascendente', '2026-01-01', '2026-06-01', 'X', 'X', 'X')$$,
  null,
  null,
  'client_reader no puede crear informes'
);

-- 3. Usuario de Org B tampoco ve informes de Org A
select set_config('request.jwt.claim.sub', '53333333-3333-3333-3333-333333333333', true);
select is(
  (select count(*)::int from public.reports),
  0,
  'admin de Org B no ve informes de Org A'
);

-- 4. Verificación pública de hashes como anon
set local role anon;
select is(
  public.verify_evidence_hash(repeat('3', 64))->>'entity_type',
  'informe_emitido',
  'anon verifica hash SHA-256 de informe emitido'
);
select is(
  public.verify_evidence_hash(repeat('1', 64))->>'entity_type',
  'video_original',
  'anon verifica hash SHA-256 de video original'
);
select is(
  public.verify_evidence_hash(repeat('2', 64))->>'entity_type',
  'fotograma_evidencia',
  'anon verifica hash SHA-256 de fotograma de evidencia'
);
select is(
  (public.verify_evidence_hash(repeat('f', 64))->>'found')::boolean,
  false,
  'anon recibe found=false para hash desconocido'
);

select * from finish();
rollback;
