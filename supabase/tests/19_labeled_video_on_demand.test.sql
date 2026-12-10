-- Video rotulado a pedido (pantalla del operador, 2026-12-10): ya no se genera siempre; se pide
-- con request_labeled_video y la cola lo corre aunque la corrida ya esté en revisión o finalizada.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(12);

do $$
declare
  v_org uuid := 'a1900000-0000-4000-8000-0000000000a1';
  v_org2 uuid := 'a1900000-0000-4000-8000-0000000000a2';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    ('a1900000-0000-4000-8000-0000000000b2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'lv_op@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('a1900000-0000-4000-8000-0000000000b3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'lv_viewer@test.local', 'x', now(), now(), now(), '', '', '', ''),
    ('a1900000-0000-4000-8000-0000000000b4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'lv_out@test.local', 'x', now(), now(), now(), '', '', '', '');
  insert into public.organizations (id, name, slug) values
    (v_org, 'LV Org', 'lv-org'),
    (v_org2, 'LV Otra', 'lv-otra');
  insert into public.organization_members (org_id, user_id, role) values
    (v_org, 'a1900000-0000-4000-8000-0000000000b2', 'operator'),
    (v_org, 'a1900000-0000-4000-8000-0000000000b3', 'viewer'),
    (v_org2, 'a1900000-0000-4000-8000-0000000000b4', 'admin');
  insert into public.routes (id, org_id, code, name) values ('a1900000-0000-4000-8000-0000000000c1', v_org, 'LV-R', 'Ruta LV');
  insert into public.surveys (id, org_id, route_id, direction, survey_date) values
    ('a1900000-0000-4000-8000-0000000000d1', v_org, 'a1900000-0000-4000-8000-0000000000c1', 'ascendente', '2026-12-01');
  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, upload_status, duration_seconds) values
    ('a1900000-0000-4000-8000-0000000000e1', v_org, 'a1900000-0000-4000-8000-0000000000d1', 1, 'lv/a.mp4', 'a.mp4', 10, 'uploaded', 120);
  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    ('a1900000-0000-4000-8000-0000000000f1', v_org, 'a1900000-0000-4000-8000-0000000000d1', 'a1900000-0000-4000-8000-0000000000e1', '1.0', 'rfdetr-small-rdd2022', '0.1.0-rdd2022', 'internal_review', 'lv-r1', 'revision_pendiente'),
    ('a1900000-0000-4000-8000-0000000000f2', v_org, 'a1900000-0000-4000-8000-0000000000d1', 'a1900000-0000-4000-8000-0000000000e1', '1.1', 'rfdetr-small-rdd2022', '0.1.0-rdd2022', 'internal_review', 'lv-r2', 'procesando'),
    ('a1900000-0000-4000-8000-0000000000f3', v_org, 'a1900000-0000-4000-8000-0000000000d1', 'a1900000-0000-4000-8000-0000000000e1', '1.2', 'rfdetr-small-rdd2022', '0.1.0-rdd2022', 'internal_review', 'lv-r3', 'finalizado');
end;
$$;

-- ----------------------------------------------------------------- operador de la organización
set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'a1900000-0000-4000-8000-0000000000b2', true);

select is(
  (select job_type || ':' || status from public.request_labeled_video('a1900000-0000-4000-8000-0000000000f1'::uuid)),
  'render_labeled_video:queued',
  'el operador pide el video rotulado de una corrida en revisión: queda en cola'
);
select lives_ok(
  $$select public.request_labeled_video('a1900000-0000-4000-8000-0000000000f1'::uuid)$$,
  'pedirlo dos veces no falla'
);
select lives_ok(
  $$select public.request_labeled_video('a1900000-0000-4000-8000-0000000000f3'::uuid)$$,
  'también se puede pedir sobre una corrida finalizada'
);
select throws_like(
  $$select public.request_labeled_video('a1900000-0000-4000-8000-0000000000f2'::uuid)$$,
  '%todavía no terminó%',
  'no se pide mientras la corrida sigue analizando'
);

select set_config('request.jwt.claim.sub', 'a1900000-0000-4000-8000-0000000000b3', true);
select throws_like(
  $$select public.request_labeled_video('a1900000-0000-4000-8000-0000000000f1'::uuid)$$,
  '%permiso%',
  'un lector (viewer) no puede pedirlo'
);

select set_config('request.jwt.claim.sub', 'a1900000-0000-4000-8000-0000000000b4', true);
select throws_like(
  $$select public.request_labeled_video('a1900000-0000-4000-8000-0000000000f1'::uuid)$$,
  '%no encontrada%',
  'un usuario de otra organización no puede pedirlo'
);

reset role;

select is(
  (select count(*)::int from public.processing_jobs
    where run_id = 'a1900000-0000-4000-8000-0000000000f1' and job_type = 'render_labeled_video'),
  1,
  'pedirlo dos veces deja un solo trabajo'
);

-- Un intento fallido se puede volver a pedir.
update public.processing_jobs set status = 'failed', error_message = 'x'
where run_id = 'a1900000-0000-4000-8000-0000000000f1' and job_type = 'render_labeled_video';
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1900000-0000-4000-8000-0000000000b2', true);
select is(
  (select status from public.request_labeled_video('a1900000-0000-4000-8000-0000000000f1'::uuid)),
  'queued',
  'si el intento anterior falló, pedirlo de nuevo lo vuelve a poner en cola'
);
reset role;

-- ----------------------------------------------------------------- la cola lo corre
update public.processing_jobs set available_at = now() + interval '1 hour'
where run_id = 'a1900000-0000-4000-8000-0000000000f1';

select is(
  (select run_id from public.claim_next_job('w-lv', 60, array['render_labeled_video'])),
  'a1900000-0000-4000-8000-0000000000f3'::uuid,
  'el worker toma el video rotulado aunque la corrida esté finalizada'
);

update public.processing_jobs set available_at = now()
where run_id = 'a1900000-0000-4000-8000-0000000000f1';
select is(
  (select run_id from public.claim_next_job('w-lv', 60, array['render_labeled_video'])),
  'a1900000-0000-4000-8000-0000000000f1'::uuid,
  'y sobre una corrida en revisión'
);
select lives_ok(
  $$select public.complete_job(
      (select id from public.processing_jobs where run_id = 'a1900000-0000-4000-8000-0000000000f1' and job_type = 'render_labeled_video'),
      'w-lv', '[]'::jsonb, null, 'Video rotulado generado', true)$$,
  'el worker cierra el trabajo'
);
select is(
  (select status from public.processing_runs where id = 'a1900000-0000-4000-8000-0000000000f1'),
  'revision_pendiente',
  'terminar el video rotulado no cambia el estado de la corrida'
);

select * from finish();
rollback;
