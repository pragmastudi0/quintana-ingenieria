-- Rediseño UX §7.4: el ingeniero (validator) crea y edita borradores de informe;
-- emitir y compartir siguen siendo solo del admin; operator y viewer no crean.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

create function pg_temp.affected(p_sql text) returns int language plpgsql as $f$
declare n int;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
end;
$f$;
grant execute on function pg_temp.affected(text) to public;

select plan(12);

do $$
declare
  v_org uuid := 'a2200000-0000-4000-8000-0000000000a1';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    ('a2200000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a22_admin@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('a2200000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a22_valid@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('a2200000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a22_oper@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('a2200000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a22_viewer@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('a2200000-0000-4000-8000-000000000005', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a22_cliente@test.local', 'x', now(), now(), now(), '', '', '', '');
  insert into public.organizations (id, name, slug) values (v_org, 'A22 Org', 'a22-org');
  insert into public.organization_members (org_id, user_id, role) values
    (v_org, 'a2200000-0000-4000-8000-000000000001', 'admin'),
    (v_org, 'a2200000-0000-4000-8000-000000000002', 'validator'),
    (v_org, 'a2200000-0000-4000-8000-000000000003', 'operator'),
    (v_org, 'a2200000-0000-4000-8000-000000000004', 'viewer'),
    (v_org, 'a2200000-0000-4000-8000-000000000005', 'client_reader');
  insert into public.routes (id, org_id, code, name) values
    ('a2200000-0000-4000-8000-00000000a0a1', v_org, 'A22-R', 'Ruta');
  insert into public.reports (id, org_id, route_id, direction, date_from, date_to, title, client_name, scope_text) values
    ('a2200000-0000-4000-8000-0000000ea001', v_org, 'a2200000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-01-01', '2026-02-01', 'Para emitir', 'C', 'a');
end;
$$;

-- Un informe ya emitido (por el servidor, como en producción).
set local role service_role;
insert into storage.objects (bucket_id, name) values ('survey-reports', 'a2200000-0000-4000-8000-0000000000a1/a2200000-0000-4000-8000-0000000ea001/v1.pdf');
select is(
  (select status from public.emit_report('a2200000-0000-4000-8000-0000000ea001'::uuid, 'a2200000-0000-4000-8000-000000000001'::uuid,
     'a2200000-0000-4000-8000-0000000000a1/a2200000-0000-4000-8000-0000000ea001/v1.pdf', repeat('7', 64), '{}'::jsonb)),
  'emitido', 'preparación: hay un informe emitido');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);

-- ---------------------------------------------------------------- validator
select set_config('request.jwt.claim.sub', 'a2200000-0000-4000-8000-000000000002', true);
select lives_ok($$insert into public.reports (id, org_id, route_id, direction, date_from, date_to, title, client_name, scope_text) values ('a2200000-0000-4000-8000-0000000eb001', 'a2200000-0000-4000-8000-0000000000a1', 'a2200000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-03-01', '2026-04-01', 'Borrador del ingeniero', 'C', 'a')$$,
  '§7.4 validator: crea un borrador');
select is((select status from public.reports where id = 'a2200000-0000-4000-8000-0000000eb001'), 'borrador', '§7.4 validator: lo que crea queda como borrador');
select is(pg_temp.affected($q$update public.reports set title = 'Editado por el ingeniero' where id = 'a2200000-0000-4000-8000-0000000eb001'$q$), 1,
  '§7.4 validator: edita su borrador');
select is(pg_temp.affected($q$update public.reports set title = 'x' where id = 'a2200000-0000-4000-8000-0000000ea001'$q$), 0,
  '§7.4 validator: no edita un informe emitido');
select throws_ok($$select public.emit_report('a2200000-0000-4000-8000-0000000eb001'::uuid, 'a2200000-0000-4000-8000-000000000002'::uuid, 'x/y/v1.pdf', repeat('8', 64), '{}'::jsonb)$$,
  '42501', null, '§7.4 validator: no emite');
select throws_ok($$update public.reports set status = 'emitido' where id = 'a2200000-0000-4000-8000-0000000eb001'$$,
  '42501', null, '§7.4 validator: no cambia el estado a emitido');
select throws_ok($$select public.share_report_with_email('a2200000-0000-4000-8000-0000000ea001'::uuid, 'a22_cliente@test.local')$$,
  'P0001', null, '§7.4 validator: no comparte');
select is(pg_temp.affected($q$delete from public.reports where id = 'a2200000-0000-4000-8000-0000000eb001'$q$), 0,
  '§7.4 validator: no borra borradores (solo admin)');

-- ---------------------------------------------------------------- operator y viewer
select set_config('request.jwt.claim.sub', 'a2200000-0000-4000-8000-000000000003', true);
select throws_ok($$insert into public.reports (org_id, route_id, direction, date_from, date_to, title, client_name, scope_text) values ('a2200000-0000-4000-8000-0000000000a1', 'a2200000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-01-01', '2026-02-01', 'x', 'c', 'a')$$,
  '42501', null, '§7.4 operator: no crea borradores');
select set_config('request.jwt.claim.sub', 'a2200000-0000-4000-8000-000000000004', true);
select throws_ok($$insert into public.reports (org_id, route_id, direction, date_from, date_to, title, client_name, scope_text) values ('a2200000-0000-4000-8000-0000000000a1', 'a2200000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-01-01', '2026-02-01', 'x', 'c', 'a')$$,
  '42501', null, '§7.4 viewer: no crea borradores');
select is(pg_temp.affected($q$update public.reports set title = 'x' where id = 'a2200000-0000-4000-8000-0000000eb001'$q$), 0,
  '§7.4 viewer: no edita borradores');

select * from finish();
rollback;
