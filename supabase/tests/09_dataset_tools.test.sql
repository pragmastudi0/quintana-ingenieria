begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(8);

do $$
declare
  v_org_a uuid := '4aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := '4bbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_user_a uuid := '41111111-1111-1111-1111-111111111111';
  v_user_b uuid := '42222222-2222-2222-2222-222222222222';
  v_dv_a uuid := '43333333-3333-3333-3333-333333333331';
  v_item_a uuid := '44444444-4444-4444-4444-444444444441';
  v_eval_a uuid := '45555555-5555-5555-5555-555555555551';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_user_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ds_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_user_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ds_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'DS Org A', 'ds-org-a'),
    (v_org_b, 'DS Org B', 'ds-org-b');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_user_a, 'admin'),
    (v_org_b, v_user_b, 'admin');

  insert into public.dataset_versions (id, org_id, name, version, description, created_by)
  values (v_dv_a, v_org_a, 'cordoba-rp34', 'v1.0.0', 'Dataset piloto', v_user_a);

  insert into public.dataset_items (id, org_id, dataset_version_id, split, route_segment_key, image_filename, image_sha256, image_license, annotated_by, annotations)
  values (v_item_a, v_org_a, v_dv_a, 'train', 'rp34:asc:10.000', 'frame_1.jpg', repeat('a', 64), 'Propiedad Org A', 'Ing. A', '{"boxes":[]}'::jsonb);

  insert into public.model_evaluations (id, org_id, dataset_version_id, model_name, model_version, task_type, metrics, evaluated_by)
  values (v_eval_a, v_org_a, v_dv_a, 'rfdetr', '0.1.0', 'pavement', '{"mAP50": 0.85}'::jsonb, v_user_a);
end;
$$;

-- 1. Inmutabilidad append-only en dataset_versions, dataset_items y model_evaluations
select throws_ok(
  $$update public.dataset_versions set version = 'v1.0.1' where id = '43333333-3333-3333-3333-333333333331'$$,
  null,
  null,
  'dataset_versions es inmutable ante UPDATE'
);
select throws_ok(
  $$delete from public.dataset_versions where id = '43333333-3333-3333-3333-333333333331'$$,
  null,
  null,
  'dataset_versions es inmutable ante DELETE'
);
select throws_ok(
  $$update public.dataset_items set split = 'test' where id = '44444444-4444-4444-4444-444444444441'$$,
  null,
  null,
  'dataset_items es inmutable ante UPDATE'
);
select throws_ok(
  $$delete from public.model_evaluations where id = '45555555-5555-5555-5555-555555555551'$$,
  null,
  null,
  'model_evaluations es inmutable ante DELETE'
);

-- 2. RLS multi-organización
set local role authenticated;
select set_config('request.jwt.claim.sub', '41111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select count(*)::int from public.dataset_versions where id = '43333333-3333-3333-3333-333333333331'),
  1,
  'Org A ve su dataset_version'
);

select set_config('request.jwt.claim.sub', '42222222-2222-2222-2222-222222222222', true);

select is(
  (select count(*)::int from public.dataset_versions),
  0,
  'Org B no ve dataset_versions de Org A'
);
select is(
  (select count(*)::int from public.model_evaluations),
  0,
  'Org B no ve model_evaluations de Org A'
);
select throws_ok(
  $$insert into public.model_evaluations (org_id, dataset_version_id, model_name, model_version, task_type, metrics)
    values ('4aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '43333333-3333-3333-3333-333333333331', 'x', '1', 'pavement', '{}'::jsonb)$$,
  null,
  null,
  'Org B no puede insertar evaluaciones en dataset_version de Org A'
);

select * from finish();
rollback;
