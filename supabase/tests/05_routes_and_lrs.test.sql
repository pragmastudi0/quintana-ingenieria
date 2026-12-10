begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(14);

do $$
declare
  v_org_a uuid := 'faaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := 'fbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_user_a uuid := 'f1111111-1111-1111-1111-111111111111';
  v_user_b uuid := 'f2222222-2222-2222-2222-222222222222';
  v_route_a uuid := 'f3333333-3333-3333-3333-333333333331';
  v_route_no_milestones uuid := 'f3333333-3333-3333-3333-333333333332';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_user_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'lrs_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_user_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'lrs_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'LRS Org A', 'lrs-org-a'),
    (v_org_b, 'LRS Org B', 'lrs-org-b');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_user_a, 'admin'),
    (v_org_b, v_user_b, 'admin');

  -- Eje recto hacia el norte (~2.2 km) sobre longitud -64.1800 desde -31.4200 a -31.4000
  insert into public.routes (id, org_id, code, name, axis_geom, off_route_threshold_m) values
    (
      v_route_a,
      v_org_a,
      'RP-34-TEST',
      'Ruta Prueba Calibrada',
      extensions.ST_GeomFromText('LINESTRING(-64.1800 -31.4200, -64.1800 -31.4000)', 4326),
      30.0
    ),
    (
      v_route_no_milestones,
      v_org_a,
      'RP-34-SIN-MOJONES',
      'Ruta Sin Mojones',
      extensions.ST_GeomFromText('LINESTRING(-64.1800 -31.4200, -64.1800 -31.4000)', 4326),
      30.0
    );

  -- Dos mojones en fracciones 0.25 y 0.75 del eje
  insert into public.route_milestones (org_id, route_id, km, label, geom, created_by) values
    (v_org_a, v_route_a, 10.000, 'Mojón 10', extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1800, -31.4150), 4326), v_user_a),
    (v_org_a, v_route_a, 12.000, 'Mojón 12', extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1800, -31.4050), 4326), v_user_a);
end;
$$;

-- 1. Mojones calcularon axis_fraction correctamente (0.25 y 0.75)
select ok(
  abs((select axis_fraction from public.route_milestones where route_id = 'f3333333-3333-3333-3333-333333333331' and km = 10.000) - 0.25) < 0.01,
  'mojón km 10 tiene axis_fraction ~ 0.25'
);
select ok(
  abs((select axis_fraction from public.route_milestones where route_id = 'f3333333-3333-3333-3333-333333333331' and km = 12.000) - 0.75) < 0.01,
  'mojón km 12 tiene axis_fraction ~ 0.75'
);

-- 2. Punto medio entre mojones (-31.4100, lat exacto a mitad) -> km ~ 11.000, confianza B, nunca A
select ok(
  abs((select chainage_km from public.project_point_on_route('f3333333-3333-3333-3333-333333333331', -64.1800, -31.4100, 0.0)) - 11.000) < 0.02,
  'progresiva calibrada entre dos mojones da ~ 11.000 km'
);
select is(
  (select position_confidence from public.project_point_on_route('f3333333-3333-3333-3333-333333333331', -64.1800, -31.4100, 0.0)),
  'B',
  'progresiva calibrada entre dos mojones tiene confianza B (nunca A)'
);

-- 3. Detección de sentido ascendente (heading 5 deg vs eje norte 0 deg) y descendente (heading 185 deg)
select is(
  (select detected_direction from public.project_point_on_route('f3333333-3333-3333-3333-333333333331', -64.1800, -31.4100, 5.0)),
  'ascendente',
  'rumbo alineado con el eje se detecta como ascendente'
);
select is(
  (select detected_direction from public.project_point_on_route('f3333333-3333-3333-3333-333333333331', -64.1800, -31.4100, 185.0)),
  'descendente',
  'rumbo opuesto al eje se detecta como descendente'
);

-- 4. Ruta sin mojones: sin referencia de km la confianza es none y no hay progresiva
--    (auditoría A-05; cambio de intención autorizado por el usuario el 2026-12-10).
select is(
  (select position_confidence from public.project_point_on_route('f3333333-3333-3333-3333-333333333332', -64.1800, -31.4100, 0.0)),
  'none',
  'ruta sin mojones asigna confianza none'
);
select ok(
  (select chainage_km is null from public.project_point_on_route('f3333333-3333-3333-3333-333333333332', -64.1800, -31.4100, 0.0)),
  'ruta sin mojones no inventa una progresiva desde el inicio del eje'
);

-- 5. Punto fuera de ruta (> 30 m al este: +0.002 deg lon son ~190 m) -> is_off_route = true y chainage_km = null
select is(
  (select is_off_route from public.project_point_on_route('f3333333-3333-3333-3333-333333333331', -64.1780, -31.4100, 0.0)),
  true,
  'punto a ~190 m del eje se marca fuera de ruta'
);
select is(
  (select chainage_km from public.project_point_on_route('f3333333-3333-3333-3333-333333333331', -64.1780, -31.4100, 0.0)),
  null::numeric(8, 3),
  'punto fuera de ruta no recibe progresiva'
);
select ok(
  (select axis_distance_m > 100.0 from public.project_point_on_route('f3333333-3333-3333-3333-333333333331', -64.1780, -31.4100, 0.0)),
  'punto fuera de ruta registra distancia perpendicular al eje'
);

-- 6. RLS y RPCs multi-organización
set local role authenticated;
select set_config('request.jwt.claim.sub', 'f1111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select count(*)::int from public.route_milestones where route_id = 'f3333333-3333-3333-3333-333333333331'),
  2,
  'usuario Org A ve los 2 mojones de su ruta'
);

select set_config('request.jwt.claim.sub', 'f2222222-2222-2222-2222-222222222222', true);

select is(
  (select count(*)::int from public.route_milestones where route_id = 'f3333333-3333-3333-3333-333333333331'),
  0,
  'usuario Org B no ve mojones de Org A por RLS'
);

select throws_ok(
  $$select public.upsert_route_milestone('f3333333-3333-3333-3333-333333333331'::uuid, 15.0, -64.18, -31.40, 'Invasor')$$,
  null,
  null,
  'usuario Org B no puede crear mojones en ruta de Org A'
);

select * from finish();
rollback;
