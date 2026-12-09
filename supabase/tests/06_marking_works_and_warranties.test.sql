begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(10);

do $$
declare
  v_org_a uuid := '1aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := '1bbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_user_a uuid := '11111111-1111-1111-1111-111111111119';
  v_user_b uuid := '12222222-2222-2222-2222-222222222229';
  v_route_a uuid := '13333333-3333-3333-3333-333333333339';
  v_work_covered uuid := '14444444-4444-4444-4444-444444444441';
  v_work_orphan uuid := '14444444-4444-4444-4444-444444444442';
  v_survey_match uuid := '15555555-5555-5555-5555-555555555551';
  v_survey_out_date uuid := '15555555-5555-5555-5555-555555555552';
  v_survey_out_km uuid := '15555555-5555-5555-5555-555555555553';
  v_survey_wrong_dir uuid := '15555555-5555-5555-5555-555555555554';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_user_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'mw_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_user_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'mw_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'Marking Org A', 'marking-org-a'),
    (v_org_b, 'Marking Org B', 'marking-org-b');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_user_a, 'admin'),
    (v_org_b, v_user_b, 'admin');

  insert into public.routes (id, org_id, code, name) values
    (v_route_a, v_org_a, 'RP-9', 'Ruta Demarcación');

  -- Trabajos: km 10..20 vigente 2026-01-01..2027-01-01, y otro trabajo en km 50..60 sin relevamientos
  insert into public.marking_works (id, org_id, route_id, direction, km_from, km_to, marking_type, material, executed_at, warranty_ends_at, responsible, created_by)
  values
    (v_work_covered, v_org_a, v_route_a, 'ascendente', 10.000, 20.000, 'borde', 'Termoplástico reflectivo', '2026-01-01', '2027-01-01', 'Ing. Pérez', v_user_a),
    (v_work_orphan, v_org_a, v_route_a, 'ascendente', 50.000, 60.000, 'eje', 'Acrílico base solvente', '2026-06-01', '2027-06-01', 'Ing. Gómez', v_user_a);

  -- Relevamientos
  insert into public.surveys (id, org_id, route_id, km_from, km_to, direction, survey_date, created_by)
  values
    (v_survey_match, v_org_a, v_route_a, 15.000, 25.000, 'ascendente', '2026-04-01', v_user_a),
    (v_survey_out_date, v_org_a, v_route_a, 12.000, 14.000, 'ascendente', '2025-12-15', v_user_a),
    (v_survey_out_km, v_org_a, v_route_a, 30.000, 35.000, 'ascendente', '2026-04-01', v_user_a),
    (v_survey_wrong_dir, v_org_a, v_route_a, 12.000, 14.000, 'descendente', '2026-04-01', v_user_a);
end;
$$;

-- 1. Solo el relevamiento que solapa progresivas, sentido y fecha queda vinculado
select is(
  (select count(*)::int from public.survey_marking_works where marking_work_id = '14444444-4444-4444-4444-444444444441'),
  1,
  'se vincula automáticamente el relevamiento con solape de tramo, sentido y fecha'
);
select is(
  (select survey_id from public.survey_marking_works where marking_work_id = '14444444-4444-4444-4444-444444444441'),
  '15555555-5555-5555-5555-555555555551'::uuid,
  'el vínculo corresponde al relevamiento válido y excluye los demás'
);
select is(
  (select count(*)::int from public.survey_marking_works where survey_id in ('15555555-5555-5555-5555-555555555552', '15555555-5555-5555-5555-555555555553', '15555555-5555-5555-5555-555555555554')),
  0,
  'relevamientos fuera de fecha, tramo o sentido no se vinculan'
);

-- 2. Si el relevamiento fuera de tramo se mueve al tramo del trabajo, se vincula; si vuelve a salir, se desvincula
do $$
begin
  update public.surveys
  set km_from = 18.000, km_to = 22.000
  where id = '15555555-5555-5555-5555-555555555553';
end;
$$;

select is(
  (select count(*)::int from public.survey_marking_works where marking_work_id = '14444444-4444-4444-4444-444444444441'),
  2,
  'actualizar progresivas de un relevamiento dispara revinculación automática'
);

do $$
begin
  update public.surveys
  set km_from = 30.000, km_to = 35.000
  where id = '15555555-5555-5555-5555-555555555553';
end;
$$;

select is(
  (select count(*)::int from public.survey_marking_works where marking_work_id = '14444444-4444-4444-4444-444444444441'),
  1,
  'mover el relevamiento fuera del tramo limpia el vínculo automático obsoleto'
);

-- 3. Vista de estado de garantías y RLS multi-organización
set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111119', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select post_execution_surveys_count from public.marking_works_status_view where id = '14444444-4444-4444-4444-444444444441'),
  1,
  'marking_works_status_view cuenta 1 relevamiento posterior para el trabajo cubierto'
);
select is(
  (select post_execution_surveys_count from public.marking_works_status_view where id = '14444444-4444-4444-4444-444444444442'),
  0,
  'marking_works_status_view detecta trabajos sin relevamiento posterior'
);

-- Org B no ve nada ni puede insertar contra Org A
select set_config('request.jwt.claim.sub', '12222222-2222-2222-2222-222222222229', true);

select is(
  (select count(*)::int from public.marking_works_status_view),
  0,
  'usuario Org B ve 0 trabajos de demarcación de Org A por RLS'
);
select is(
  (select count(*)::int from public.survey_marking_works),
  0,
  'usuario Org B ve 0 vínculos survey_marking_works de Org A por RLS'
);
select throws_ok(
  $$insert into public.marking_works (org_id, route_id, direction, km_from, km_to, marking_type, material, executed_at, warranty_ends_at, responsible)
    values ('1aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '13333333-3333-3333-3333-333333333339', 'ascendente', 1, 2, 'borde', 'X', '2026-01-01', '2027-01-01', 'X')$$,
  null,
  null,
  'usuario Org B no puede crear trabajos de demarcación en Org A'
);

select * from finish();
rollback;
