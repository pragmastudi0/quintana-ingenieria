-- Auditoría 2026-12-10 — Tanda 1: autorización por rol (A-03) y compartir informes (M-02).
-- Matriz: viewer solo lectura; operator opera relevamientos; validator además valida;
-- admin además catálogo (rutas, mojones, obras), informes, compartir y licencias.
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

select plan(34);

do $$
declare
  v_org uuid := 'a1400000-0000-4000-8000-0000000000a1';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    ('a1400000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a14_admin@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('a1400000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a14_valid@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('a1400000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a14_oper@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('a1400000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a14_viewer@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('a1400000-0000-4000-8000-000000000005', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a14_cliente@test.local', 'x', now(), now(), now(), '', '', '', '');
  insert into public.organizations (id, name, slug) values (v_org, 'A14 Org', 'a14-org');
  insert into public.organization_members (org_id, user_id, role) values
    (v_org, 'a1400000-0000-4000-8000-000000000001', 'admin'),
    (v_org, 'a1400000-0000-4000-8000-000000000002', 'validator'),
    (v_org, 'a1400000-0000-4000-8000-000000000003', 'operator'),
    (v_org, 'a1400000-0000-4000-8000-000000000004', 'viewer');
  insert into public.routes (id, org_id, code, name, axis_geom) values
    ('a1400000-0000-4000-8000-00000000a0a1', v_org, 'A14-R', 'Ruta', extensions.ST_GeomFromText('LINESTRING(-64.0 -31.0, -64.0 -31.1)', 4326));
  insert into public.surveys (id, org_id, route_id, direction, survey_date) values
    ('a1400000-0000-4000-8000-00000005a001', v_org, 'a1400000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-04-01');
  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status) values
    ('a1400000-0000-4000-8000-00000007a001', v_org, 'a1400000-0000-4000-8000-00000005a001', 1, v_org || '/s/v/o.mp4', 'o.mp4', 10, repeat('4', 64), 'uploaded');
  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    ('a1400000-0000-4000-8000-00000009a001', v_org, 'a1400000-0000-4000-8000-00000005a001', 'a1400000-0000-4000-8000-00000007a001', '1.0', 'rfdetr', '0.1.0', 'internal_review', 'a14-run', 'revision_pendiente');
  insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256) values
    ('a1400000-0000-4000-8000-0000000fa001', v_org, 'a1400000-0000-4000-8000-00000005a001', 'a1400000-0000-4000-8000-00000007a001', 'a1400000-0000-4000-8000-00000009a001', 0, 0, 0, 'p', repeat('5', 64));
  insert into public.observations (id, org_id, survey_id, video_id, run_id, frame_id, indicator_group, class_code, confidence, bbox, model_name, model_version) values
    ('a1400000-0000-4000-8000-0000000ba001', v_org, 'a1400000-0000-4000-8000-00000005a001', 'a1400000-0000-4000-8000-00000007a001', 'a1400000-0000-4000-8000-00000009a001', 'a1400000-0000-4000-8000-0000000fa001', 'baches', 'bache', 0.9, '{}', 'rfdetr', '0.1.0');
  insert into public.reports (id, org_id, route_id, direction, date_from, date_to, title, client_name, scope_text) values
    ('a1400000-0000-4000-8000-0000000ea001', v_org, 'a1400000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-01-01', '2026-02-01', 'Borrador', 'C', 'a'),
    ('a1400000-0000-4000-8000-0000000ea002', v_org, 'a1400000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-01-01', '2026-02-01', 'Borrador compartido a mano', 'C', 'a');
  -- Un comitente al que alguien le compartió un borrador (estado previo inseguro).
  insert into public.organization_members (org_id, user_id, role) values (v_org, 'a1400000-0000-4000-8000-000000000005', 'client_reader');
  insert into public.report_shares (report_id, org_id, user_id) values
    ('a1400000-0000-4000-8000-0000000ea002', v_org, 'a1400000-0000-4000-8000-000000000005');
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);

-- ---------------------------------------------------------------- viewer
select set_config('request.jwt.claim.sub', 'a1400000-0000-4000-8000-000000000004', true);
select is((select count(*)::int from public.surveys), 1, 'viewer: lee relevamientos');
select throws_ok($$select public.validate_observation('a1400000-0000-4000-8000-0000000ba001'::uuid, 'confirmado')$$, 'P0001', null, 'A-03 viewer: no valida');
select throws_ok($$insert into public.surveys (org_id, route_id, direction, survey_date) values ('a1400000-0000-4000-8000-0000000000a1', 'a1400000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-12-02')$$, '42501', null, 'A-03 viewer: no crea relevamientos');
select is(pg_temp.affected($q$update public.surveys set km_from = 1$q$), 0, 'A-03 viewer: no edita relevamientos');
select throws_ok($$select public.start_survey_processing('a1400000-0000-4000-8000-00000005a001'::uuid)$$, 'P0001', null, 'A-03 viewer: no inicia procesamiento');
select throws_ok($$select public.cancel_processing_run('a1400000-0000-4000-8000-00000009a001'::uuid)$$, 'P0001', null, 'A-03 viewer: no cancela corridas');
select throws_ok($$select public.save_survey_chainage_calibration('a1400000-0000-4000-8000-00000005a001'::uuid, 'ascendente', '[{"slot":"A","km":10,"method":"video_time","video_time_seconds":5}]'::jsonb)$$, 'P0001', null, 'A-03 viewer: no calibra progresivas');

-- ---------------------------------------------------------------- operator
select set_config('request.jwt.claim.sub', 'a1400000-0000-4000-8000-000000000003', true);
select lives_ok($$insert into public.surveys (org_id, route_id, direction, survey_date) values ('a1400000-0000-4000-8000-0000000000a1', 'a1400000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-12-03')$$, 'operator: crea relevamientos');
select throws_ok($$select public.validate_observation('a1400000-0000-4000-8000-0000000ba001'::uuid, 'confirmado')$$, 'P0001', null, 'A-03 operator: no valida');
select throws_ok($$insert into public.reports (org_id, route_id, direction, date_from, date_to, title, client_name, scope_text) values ('a1400000-0000-4000-8000-0000000000a1', 'a1400000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-01-01', '2026-02-01', 'x', 'c', 'a')$$, '42501', null, 'A-03 operator: no crea borradores de informe');
select is(pg_temp.affected($q$update public.reports set title = 'x'$q$), 0, 'A-03 operator: no edita borradores');
select throws_ok($$select public.share_report_with_email('a1400000-0000-4000-8000-0000000ea001'::uuid, 'a14_cliente@test.local')$$, 'P0001', null, 'A-03 operator: no comparte informes');
select throws_ok($$select public.set_run_license_status('a1400000-0000-4000-8000-00000009a001'::uuid, 'verified', 'Motivo de prueba: dictamen legal')$$, 'P0001', null, 'A-03 operator: no aprueba licencias');
select throws_ok($$insert into public.routes (org_id, code, name) values ('a1400000-0000-4000-8000-0000000000a1', 'OP', 'Ruta operador')$$, '42501', null, 'A-03 operator: no crea rutas (catálogo admin)');
select is(pg_temp.affected($q$update public.routes set name = 'x'$q$), 0, 'A-03 operator: no edita rutas');
select throws_ok($$select public.upsert_route_milestone('a1400000-0000-4000-8000-00000000a0a1'::uuid, 5, -64.0, -31.05)$$, 'P0001', null, 'A-03 operator: no carga mojones de ruta');
select throws_ok($$select public.set_route_axis_geojson('a1400000-0000-4000-8000-00000000a0a1'::uuid, '{"type":"LineString","coordinates":[[-64,-31],[-64,-31.2]]}'::jsonb)$$, 'P0001', null, 'A-03 operator: no cambia el eje');
select throws_ok($$insert into public.marking_works (org_id, route_id, direction, km_from, km_to, marking_type, material, executed_at, warranty_ends_at, responsible) values ('a1400000-0000-4000-8000-0000000000a1', 'a1400000-0000-4000-8000-00000000a0a1', 'ascendente', 0, 1, 'borde', 'pintura', '2026-01-01', '2027-01-01', 'X')$$, '42501', null, 'A-03 operator: no carga obras de demarcación');
select lives_ok($$select public.start_survey_processing('a1400000-0000-4000-8000-00000005a001'::uuid)$$, 'operator: inicia procesamiento');

-- ---------------------------------------------------------------- validator
select set_config('request.jwt.claim.sub', 'a1400000-0000-4000-8000-000000000002', true);
select lives_ok($$select public.validate_observation('a1400000-0000-4000-8000-0000000ba001'::uuid, 'confirmado')$$, 'validator: valida');
-- Requisito cambiado (rediseño UX §7.4): el ingeniero crea borradores; emitir y compartir siguen solo admin.
select lives_ok($$insert into public.reports (org_id, route_id, direction, date_from, date_to, title, client_name, scope_text) values ('a1400000-0000-4000-8000-0000000000a1', 'a1400000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-01-01', '2026-02-01', 'x', 'c', 'a')$$, '§7.4 validator: crea borradores');
select throws_ok($$select public.set_run_license_status('a1400000-0000-4000-8000-00000009a001'::uuid, 'verified', 'Motivo de prueba: dictamen legal')$$, 'P0001', null, 'A-03 validator: no aprueba licencias');

-- ---------------------------------------------------------------- admin
select set_config('request.jwt.claim.sub', 'a1400000-0000-4000-8000-000000000001', true);
select lives_ok($$insert into public.reports (org_id, route_id, direction, date_from, date_to, title, client_name, scope_text) values ('a1400000-0000-4000-8000-0000000000a1', 'a1400000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-03-01', '2026-04-01', 'x', 'c', 'a')$$, 'admin: crea borradores');
select is(pg_temp.affected($q$update public.reports set title = 'Editado' where id = 'a1400000-0000-4000-8000-0000000ea001'$q$), 1, 'admin: edita borradores');
select lives_ok($$select public.validate_observation('a1400000-0000-4000-8000-0000000ba001'::uuid, 'confirmado')$$, 'admin: valida');
select lives_ok($$insert into public.routes (org_id, code, name) values ('a1400000-0000-4000-8000-0000000000a1', 'AD', 'Ruta admin')$$, 'admin: crea rutas');
select lives_ok($$select public.upsert_route_milestone('a1400000-0000-4000-8000-00000000a0a1'::uuid, 5, -64.0, -31.05)$$, 'admin: carga mojones de ruta');

-- M-02: compartir solo emitidos, sin enumerar emails
select throws_ok($$select public.share_report_with_email('a1400000-0000-4000-8000-0000000ea001'::uuid, 'a14_cliente@test.local')$$, 'P0001', 'No se pudo compartir el informe', 'M-02: un borrador no se comparte');
reset role;
set local role service_role;
insert into storage.objects (bucket_id, name) values ('survey-reports', 'a1400000-0000-4000-8000-0000000000a1/a1400000-0000-4000-8000-0000000ea001/v1.pdf');
update public.processing_runs set license_status = 'verified' where id = 'a1400000-0000-4000-8000-00000009a001';
select is(
  (select status from public.emit_report('a1400000-0000-4000-8000-0000000ea001'::uuid, 'a1400000-0000-4000-8000-000000000001'::uuid,
     'a1400000-0000-4000-8000-0000000000a1/a1400000-0000-4000-8000-0000000ea001/v1.pdf', repeat('7', 64), '{}'::jsonb)),
  'emitido', 'admin (vía servidor): emite');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1400000-0000-4000-8000-000000000001', true);
select throws_ok($$select public.share_report_with_email('a1400000-0000-4000-8000-0000000ea001'::uuid, 'noexiste@test.local')$$, 'P0001', 'No se pudo compartir el informe', 'M-02: email inexistente da el mismo mensaje genérico');
select lives_ok($$select public.share_report_with_email('a1400000-0000-4000-8000-0000000ea001'::uuid, 'a14_cliente@test.local')$$, 'admin: comparte un informe emitido');

-- client_reader: ve solo emitidos compartidos
select set_config('request.jwt.claim.sub', 'a1400000-0000-4000-8000-000000000005', true);
select is((select count(*)::int from public.reports), 1, 'M-02: el comitente ve solo el emitido, no el borrador compartido a mano');
select is((select status from public.reports limit 1), 'emitido', 'M-02: lo que ve el comitente está emitido');

-- viewer: tampoco escribe informes ni comparte
select set_config('request.jwt.claim.sub', 'a1400000-0000-4000-8000-000000000004', true);
select throws_ok($$select public.share_report_with_email('a1400000-0000-4000-8000-0000000ea001'::uuid, 'a14_cliente@test.local')$$, 'P0001', null, 'A-03 viewer: no comparte');
reset role;

select * from finish();
rollback;
