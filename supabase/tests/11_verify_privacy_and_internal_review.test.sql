begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(16);

do $$
declare
  v_org_a uuid := '6aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := '6bbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_admin_a uuid := '61111111-1111-1111-1111-111111111111';
  v_admin_b uuid := '62222222-2222-2222-2222-222222222222';
  v_route_a uuid := '64444444-4444-4444-4444-444444444441';
  v_survey_rev uuid := '65555555-5555-5555-5555-555555555551';
  v_survey_ok uuid := '65555555-5555-5555-5555-555555555552';
  v_video_rev uuid := '66666666-6666-6666-6666-666666666661';
  v_video_ok uuid := '66666666-6666-6666-6666-666666666662';
  v_run_rev uuid := '67777777-7777-7777-7777-777777777761';
  v_run_ok uuid := '67777777-7777-7777-7777-777777777762';
  v_frame_rev uuid := '68888888-8888-8888-8888-888888888861';
  v_rep_rev uuid := '69999999-9999-9999-9999-999999999901';
  v_rep_emitted uuid := '69999999-9999-9999-9999-999999999902';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_admin_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'priv_admin_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_admin_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'priv_admin_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'Organizacion Secreta SA', 'org-secreta-sa'),
    (v_org_b, 'Org Externa SA', 'org-externa-sa');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_admin_a, 'admin'),
    (v_org_b, v_admin_b, 'admin');

  insert into public.routes (id, org_id, code, name) values
    (v_route_a, v_org_a, 'RP-34-PRIV', 'Ruta Privada Cordoba');

  insert into public.surveys (id, org_id, route_id, direction, survey_date, created_by) values
    (v_survey_rev, v_org_a, v_route_a, 'ascendente', '2026-07-01', v_admin_a),
    (v_survey_ok, v_org_a, v_route_a, 'ascendente', '2026-05-01', v_admin_a);

  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status, recorded_at, uploaded_by) values
    (v_video_rev, v_org_a, v_survey_rev, 1, 'org/s/conf.mov', 'VIDEO_CONFIDENCIAL_CORDOBA.mp4', 2048, repeat('a', 64), 'uploaded', '2026-07-01T14:00:00Z', v_admin_a),
    (v_video_ok, v_org_a, v_survey_ok, 1, 'org/s/ok.mov', 'OK.mp4', 2048, repeat('d', 64), 'uploaded', '2026-05-01T14:00:00Z', v_admin_a);

  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    (v_run_rev, v_org_a, v_survey_rev, v_video_rev, '1.0', 'rfdetr-base-rdd2022', '0.1.0', 'internal_review', 'priv-rev-key', 'finalizado'),
    (v_run_ok, v_org_a, v_survey_ok, v_video_ok, '1.0', 'rfdetr-verified', '1.0.0', 'verified', 'priv-ok-key', 'finalizado');

  insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256, is_uploaded_evidence, chainage_km, position_confidence, captured_at) values
    (v_frame_rev, v_org_a, v_survey_rev, v_video_rev, v_run_rev, 1000, 1000, 1000, 'org/s/f_priv.jpg', repeat('b', 64), true, 12.345, 'B', '2026-07-01T14:00:01Z');

  -- Auditoría C-01: un informe emitido solo se crea dentro de emit_report; el fixture usa la misma marca de sesión.
  perform set_config('app.emit_report_id', v_rep_emitted::text, true);
  insert into public.reports (id, org_id, route_id, direction, date_from, date_to, title, client_name, scope_text, status, version_number, pdf_storage_path, pdf_sha256, contains_simulated, created_by, emitted_at) values
    (v_rep_rev, v_org_a, v_route_a, 'ascendente', '2026-06-15', '2026-07-15', 'Informe Confidencial Puente km 12', 'Vialidad Provincial Secreta', 'Tramo sensible', 'borrador', null, null, null, false, v_admin_a, null),
    (v_rep_emitted, v_org_a, v_route_a, 'ascendente', '2026-04-15', '2026-05-15', 'Informe Emitido Secreto', 'Cliente Reservado', 'Alcance reservado', 'emitido', 3, 'org/rep/secreto-v3.pdf', repeat('c', 64), false, v_admin_a, '2026-05-20T10:30:00Z');
end;
$$;

-- Parte C: verificación pública (rol anon) no filtra ubicación, organización, filename ni contenido
set local role anon;

select is(
  (select coalesce(array_agg(k order by k), '{}'::text[]) from jsonb_object_keys(public.verify_evidence_hash(repeat('c', 64))) as k),
  array['entity_type', 'found', 'recorded_at', 'sha256', 'version_number'],
  'verify_evidence_hash (informe emitido) devuelve exactamente las 5 claves públicas permitidas'
);

select is(
  (public.verify_evidence_hash(repeat('c', 64))->>'found')::boolean,
  true,
  'verify_evidence_hash encuentra informe emitido'
);

select is(
  (public.verify_evidence_hash(repeat('c', 64))->>'version_number')::int,
  3,
  'verify_evidence_hash devuelve versión del informe emitido'
);

select ok(
  (public.verify_evidence_hash(repeat('c', 64))->>'recorded_at') is not null,
  'verify_evidence_hash devuelve fecha de emisión'
);

select ok(
  public.verify_evidence_hash(repeat('c', 64))::text !~* '(secreto|reservado|organizacion|cordoba|rp-34|alcance)',
  'verify_evidence_hash (informe) nunca filtra título, comitente, organización ni ruta'
);

select is(
  (select coalesce(array_agg(k order by k), '{}'::text[]) from jsonb_object_keys(public.verify_evidence_hash(repeat('a', 64))) as k),
  array['entity_type', 'found', 'recorded_at', 'sha256', 'version_number'],
  'verify_evidence_hash (video) devuelve solo claves públicas permitidas'
);

select ok(
  public.verify_evidence_hash(repeat('a', 64))::text !~* '(confidencial|cordoba|mp4|organizacion|rp-34)',
  'verify_evidence_hash (video) nunca filtra nombre de archivo ni ruta'
);

select is(
  (select coalesce(array_agg(k order by k), '{}'::text[]) from jsonb_object_keys(public.verify_evidence_hash(repeat('b', 64))) as k),
  array['entity_type', 'found', 'recorded_at', 'sha256', 'version_number'],
  'verify_evidence_hash (fotograma) devuelve solo claves públicas permitidas'
);

select ok(
  public.verify_evidence_hash(repeat('b', 64))::text !~* '(12\.345|km |fotograma #|organizacion|cordoba)',
  'verify_evidence_hash (fotograma) nunca filtra progresiva, ubicación ni organización'
);

-- Parte A.5: Bloqueo de emisión cuando hay modelo en internal_review
set local role authenticated;
select set_config('request.jwt.claim.sub', '61111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (public.get_report_evidence_bundle('69999999-9999-9999-9999-999999999901'::uuid)->>'contains_internal_review')::boolean,
  true,
  'get_report_evidence_bundle marca contains_internal_review=true'
);

-- Auditoría C-01: emit_report solo lo ejecuta el servidor (service_role) con el actor y el PDF guardado.
reset role;
set local role service_role;
insert into storage.objects (bucket_id, name) values
  ('survey-reports', '6aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/69999999-9999-9999-9999-999999999901/v4.pdf');
select throws_matching(
  $$select public.emit_report('69999999-9999-9999-9999-999999999901'::uuid, '61111111-1111-1111-1111-111111111111'::uuid, '6aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/69999999-9999-9999-9999-999999999901/v4.pdf', repeat('e', 64), '{}'::jsonb)$$,
  'internal_review',
  'emit_report bloquea emisión final mientras exista corrida internal_review'
);

-- Usuario de Org B no puede cambiar license_status de Org A
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '62222222-2222-2222-2222-222222222222', true);
select throws_ok(
  $$select public.set_run_license_status('67777777-7777-7777-7777-777777777761'::uuid, 'verified', 'Motivo de prueba: dictamen legal')$$,
  null,
  null,
  'admin de Org B no puede aprobar licencia de una corrida de Org A'
);

-- Admin de Org A aprueba la licencia y entonces emit_report funciona
select set_config('request.jwt.claim.sub', '61111111-1111-1111-1111-111111111111', true);
select is(
  (select license_status from public.set_run_license_status('67777777-7777-7777-7777-777777777761'::uuid, 'verified', 'Motivo de prueba: dictamen legal')),
  'verified',
  'admin de Org A cambia license_status a verified'
);

select is(
  (public.get_report_evidence_bundle('69999999-9999-9999-9999-999999999901'::uuid)->>'contains_internal_review')::boolean,
  false,
  'contains_internal_review pasa a false tras aprobar licencia'
);

reset role;
set local role service_role;
do $$
begin
  perform public.emit_report('69999999-9999-9999-9999-999999999901'::uuid, '61111111-1111-1111-1111-111111111111'::uuid, '6aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/69999999-9999-9999-9999-999999999901/v4.pdf', repeat('e', 64), '{}'::jsonb);
end;
$$;

select is(
  (select status from public.reports where id = '69999999-9999-9999-9999-999999999901'),
  'emitido',
  'emit_report emite el informe luego de aprobar la licencia del modelo'
);

-- Verifica versión asignada (la org+ruta ya tenía v3 emitida, debe ser 4)
select is(
  (select version_number from public.reports where id = '69999999-9999-9999-9999-999999999901'),
  4,
  'emit_report incrementa correctamente version_number tras desbloqueo'
);

select * from finish();
rollback;
