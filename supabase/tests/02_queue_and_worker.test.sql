begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(17);

-- Fixtures aisladas para pruebas de cola, reintentos, cancelación y reprocesamiento
do $$
declare
  v_org_a uuid := 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := 'cbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_user_a uuid := 'c1111111-1111-1111-1111-111111111111';
  v_user_b uuid := 'c2222222-2222-2222-2222-222222222222';
  v_route_a uuid := 'c3333333-3333-3333-3333-333333333331';
  v_route_b uuid := 'c3333333-3333-3333-3333-333333333332';
  v_survey_a uuid := 'c4444444-4444-4444-4444-444444444441';
  v_survey_b uuid := 'c4444444-4444-4444-4444-444444444442';
  v_video_a uuid := 'c5555555-5555-5555-5555-555555555551';
  v_video_b uuid := 'c5555555-5555-5555-5555-555555555552';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_user_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'queue_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_user_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'queue_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'Queue Org A', 'queue-org-a'),
    (v_org_b, 'Queue Org B', 'queue-org-b');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_user_a, 'admin'),
    (v_org_b, v_user_b, 'admin');

  insert into public.routes (id, org_id, code, name) values
    (v_route_a, v_org_a, 'QA-1', 'Ruta QA'),
    (v_route_b, v_org_b, 'QB-1', 'Ruta QB');

  insert into public.surveys (id, org_id, route_id, direction, survey_date, created_by) values
    (v_survey_a, v_org_a, v_route_a, 'ascendente', '2026-12-08', v_user_a),
    (v_survey_b, v_org_b, v_route_b, 'descendente', '2026-12-08', v_user_b);

  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, duration_seconds, upload_status, uploaded_by) values
    (v_video_a, v_org_a, v_survey_a, 1, 'caaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/s/qa.mp4', 'qa.mp4', 2048, 250.0, 'uploaded', v_user_a),
    (v_video_b, v_org_b, v_survey_b, 1, 'cbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/s/qb.mp4', 'qb.mp4', 2048, 250.0, 'uploaded', v_user_b);
end;
$$;

-- 1. Usuario A inicia corrida en Org A y usuario B en Org B
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c1111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select count(*)::int from public.start_survey_processing('c4444444-4444-4444-4444-444444444441', 'rfdetr-small-rdd2022', '0.1.0', '1.0')),
  1,
  'start_survey_processing encola 1 corrida en Org A'
);

-- Usuario autenticado NO puede operar funciones internas del worker
select throws_ok(
  $$select * from public.claim_next_job('rogue-worker', 60, null)$$,
  '42501',
  null,
  'usuario autenticado no puede ejecutar claim_next_job'
);

-- Usuario A no puede reprocesar ni cancelar datos de Org B
select throws_ok(
  $$select * from public.reprocess_survey_video('c5555555-5555-5555-5555-555555555552', 'rfdetr-small-rdd2022', '0.2.0', '1.0')$$,
  null,
  null,
  'usuario A no puede reprocesar video de Org B'
);

-- 2. Como service_role simulamos 3 fallos del job -> Error recuperable
reset role;
set local role service_role;

do $$
declare
  v_job public.processing_jobs%rowtype;
begin
  -- Intento 1 (falla)
  select * into v_job from public.claim_next_job('w-1', 60, null);
  perform public.fail_job(v_job.id, 'w-1', 'Error transitorio 1', 0);
  -- Intento 2 (falla)
  select * into v_job from public.claim_next_job('w-1', 60, null);
  perform public.fail_job(v_job.id, 'w-1', 'Error transitorio 2', 0);
  -- Intento 3 (falla definitiva)
  select * into v_job from public.claim_next_job('w-1', 60, null);
  perform public.fail_job(v_job.id, 'w-1', 'Fallo definitivo de red', 0);
end;
$$;

select is(
  (select status from public.processing_runs where video_id = 'c5555555-5555-5555-5555-555555555551' limit 1),
  'error_recuperable',
  '3 fallos llevan la corrida a error_recuperable'
);
select is(
  (select error_message from public.processing_jobs where video_id = 'c5555555-5555-5555-5555-555555555551' limit 1),
  'Fallo definitivo de red',
  'el motivo del fallo queda visible en processing_jobs'
);
select is(
  (select count(*)::int from public.claim_next_job('w-2', 60, null)),
  0,
  'no hay trabajos reclamables cuando la corrida está en error_recuperable'
);

-- 3. Reintento manual por el usuario A: vuelve a en_cola sin duplicar jobs
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c1111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select status from public.retry_processing_run((select id from public.processing_runs where video_id = 'c5555555-5555-5555-5555-555555555551' limit 1))),
  'en_cola',
  'retry_processing_run devuelve la corrida a en_cola'
);
select is(
  (select count(*)::int from public.processing_jobs where video_id = 'c5555555-5555-5555-5555-555555555551'),
  1,
  'reintentar no duplica jobs'
);

-- 4. Worker toma job y lo completa generando 2 tramos; segundo worker toma tramo 0 y vence el lease
reset role;
set local role service_role;

do $$
declare
  v_job public.processing_jobs%rowtype;
  v_run_id uuid;
begin
  select * into v_job from public.claim_next_job('w-1', 60, null);
  v_run_id := v_job.run_id;
  perform public.complete_job(
    v_job.id,
    'w-1',
    jsonb_build_array(
      jsonb_build_object(
        'job_type', 'extract_frames',
        'segment_index', 0,
        'segment_start_seconds', 0,
        'segment_end_seconds', 120,
        'idempotency_key', v_run_id::text || ':extract_frames:0'
      ),
      jsonb_build_object(
        'job_type', 'extract_frames',
        'segment_index', 1,
        'segment_start_seconds', 120,
        'segment_end_seconds', 250,
        'idempotency_key', v_run_id::text || ':extract_frames:1'
      )
    ),
    'procesando',
    'Validado en 2 tramos'
  );

  -- w-dead toma el tramo 0 y simulamos lease vencido
  select * into v_job from public.claim_next_job('w-dead', 60, array['extract_frames']);
  update public.processing_jobs
  set lease_expires_at = now() - interval '5 seconds'
  where id = v_job.id;
end;
$$;

-- w-alive retoma el tramo vencido con attempt = 2
select is(
  (select locked_by from public.claim_next_job('w-alive', 60, array['extract_frames'])),
  'w-alive',
  'otro worker retoma trabajo cuyo arrendamiento venció'
);

-- 5. Cancelar la corrida impide renovar lease y deja evento registrado
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c1111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select status from public.cancel_processing_run((select id from public.processing_runs where video_id = 'c5555555-5555-5555-5555-555555555551' limit 1), 'Cancelación de prueba')),
  'cancelado',
  'cancel_processing_run marca la corrida como cancelado'
);

reset role;
set local role service_role;

select is(
  public.renew_job_lease(
    (select id from public.processing_jobs where video_id = 'c5555555-5555-5555-5555-555555555551' and segment_index = 0 and job_type = 'extract_frames'),
    'w-alive',
    60,
    50::smallint
  ),
  false,
  'renew_job_lease devuelve false cuando la corrida fue cancelada'
);
select is(
  (select count(*)::int from public.processing_events where run_id = (select id from public.processing_runs where video_id = 'c5555555-5555-5555-5555-555555555551' limit 1) and to_status = 'cancelado'),
  1,
  'cancelar registra evento en processing_events'
);

-- 6. Reprocesar con modelo nuevo crea otra corrida y conserva la anterior
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c1111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select model_version from public.reprocess_survey_video('c5555555-5555-5555-5555-555555555551', 'rfdetr-small-rdd2022', '0.2.0', '1.0')),
  '0.2.0',
  'reprocess_survey_video crea corrida con nueva versión de modelo'
);
select is(
  (select count(*)::int from public.processing_runs where video_id = 'c5555555-5555-5555-5555-555555555551'),
  2,
  'reprocesar conserva la corrida anterior y agrega la nueva'
);

-- Usuario B no puede cancelar ni reintentar la corrida de A
select set_config('request.jwt.claim.sub', 'c2222222-2222-2222-2222-222222222222', true);
select throws_ok(
  $$select * from public.cancel_processing_run((select id from public.processing_runs where video_id = 'c5555555-5555-5555-5555-555555555551' limit 1), 'hack')$$,
  null,
  null,
  'usuario B no puede cancelar corrida de Org A'
);
select throws_ok(
  $$select * from public.retry_processing_run((select id from public.processing_runs where video_id = 'c5555555-5555-5555-5555-555555555551' limit 1))$$,
  null,
  null,
  'usuario B no puede reintentar corrida de Org A'
);

-- Al volver a llamar reprocess_survey_video con misma clave no duplica
select set_config('request.jwt.claim.sub', 'c1111111-1111-1111-1111-111111111111', true);
select is(
  (select count(*)::int from (
    select * from public.reprocess_survey_video('c5555555-5555-5555-5555-555555555551', 'rfdetr-small-rdd2022', '0.2.0', '1.0')
  ) t where (select count(*) from public.processing_runs where video_id = 'c5555555-5555-5555-5555-555555555551') = 2),
  1,
  'reprocess_survey_video es idempotente ante misma clave'
);

reset role;
select * from finish();
rollback;
