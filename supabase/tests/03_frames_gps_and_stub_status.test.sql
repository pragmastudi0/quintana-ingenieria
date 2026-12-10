begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(16);

do $$
declare
  v_org_a uuid := 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := 'dbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_user_a uuid := 'd1111111-1111-1111-1111-111111111111';
  v_user_b uuid := 'd2222222-2222-2222-2222-222222222222';
  v_route_a uuid := 'd3333333-3333-3333-3333-333333333331';
  v_survey_a uuid := 'd4444444-4444-4444-4444-444444444441';
  v_video_a uuid := 'd5555555-5555-5555-5555-555555555551';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_user_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'frames_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_user_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'frames_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'Frames Org A', 'frames-org-a'),
    (v_org_b, 'Frames Org B', 'frames-org-b');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_user_a, 'admin'),
    (v_org_b, v_user_b, 'admin');

  insert into public.routes (id, org_id, code, name) values
    (v_route_a, v_org_a, 'FA-1', 'Ruta FA');

  insert into public.surveys (id, org_id, route_id, direction, survey_date, created_by) values
    (v_survey_a, v_org_a, v_route_a, 'ascendente', '2026-12-09', v_user_a);

  insert into public.survey_videos (
    id, org_id, survey_id, chapter_index, storage_path, original_filename,
    file_size_bytes, duration_seconds, upload_status, uploaded_by,
    recorded_at, rotation_degrees, is_vfr
  ) values (
    v_video_a, v_org_a, v_survey_a, 1,
    'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/s/fa.mov', 'IMG_0001.MOV',
    4096, 120.0, 'uploaded', v_user_a,
    '2026-12-09T12:00:00Z', 90, true
  );
end;
$$;

-- 1. Bucket privado survey-frames
select is(
  (select public from storage.buckets where id = 'survey-frames'),
  false,
  'bucket privado survey-frames existe y no es público'
);

-- 2. Metadatos Hito 1.3 en survey_videos
select is(
  (select rotation_degrees from public.survey_videos where id = 'd5555555-5555-5555-5555-555555555551'),
  90,
  'survey_videos almacena rotation_degrees'
);
select is(
  (select is_vfr from public.survey_videos where id = 'd5555555-5555-5555-5555-555555555551'),
  true,
  'survey_videos almacena is_vfr'
);

-- 3. Usuario autenticado inicia corrida y NO puede llamar mark_job_not_implemented
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd1111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select count(*)::int from public.start_survey_processing('d4444444-4444-4444-4444-444444444441', 'rfdetr-small-rdd2022', '0.1.0', '1.0')),
  1,
  'usuario A inicia corrida'
);

select throws_ok(
  $$select * from public.mark_job_not_implemented('00000000-0000-0000-0000-000000000000'::uuid, 'rogue', 'test')$$,
  '42501',
  null,
  'usuario autenticado no puede ejecutar mark_job_not_implemented'
);

-- 4. Como service_role probamos mark_job_not_implemented + video_frames + quality_summary
reset role;
set local role service_role;

do $$
declare
  v_job public.processing_jobs%rowtype;
  v_run_id uuid;
begin
  select * into v_job from public.claim_next_job('w-stub', 60, null);
  v_run_id := v_job.run_id;

  insert into public.video_frames (
    org_id, survey_id, video_id, run_id,
    frame_index, timestamp_ms, survey_timestamp_ms,
    storage_path, sha256, width, height,
    geom, speed_kmh, heading_deg, chainage_km,
    chainage_is_estimated, position_confidence, blur_score, brightness_mean, captured_at
  ) values (
    'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    'd4444444-4444-4444-4444-444444444441',
    'd5555555-5555-5555-5555-555555555551',
    v_run_id,
    0, 0, 0,
    'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/s/r/frame_0.jpg', repeat('a', 64), 1080, 1920,
    extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1888, -31.4201), 4326),
    42.5, 180.0, 10.125,
    true, 'B', 120.5, 128.0, '2026-12-09T12:00:00Z'
  );

  update public.processing_runs
  set
    frames_extracted = 1,
    frames_discarded = 2,
    quality_summary = jsonb_build_object(
      'gps_source', 'gpx',
      'gps_coverage_pct', 95.5,
      'max_gps_gap_seconds', 1.0,
      'gps_time_offset_seconds', 0.0,
      'discarded_blur', 1,
      'discarded_exposure', 0,
      'discarded_stopped', 1
    )
  where id = v_run_id;

  perform public.mark_job_not_implemented(
    v_job.id,
    'w-stub',
    'Paso no implementado todavía: detección de deterioros'
  );
end;
$$;

select is(
  (select status from public.processing_jobs where video_id = 'd5555555-5555-5555-5555-555555555551' limit 1),
  'not_implemented',
  'mark_job_not_implemented marca el job como not_implemented'
);

select is(
  (select status from public.processing_runs where video_id = 'd5555555-5555-5555-5555-555555555551' limit 1),
  'paso_no_implementado',
  'la corrida queda en paso_no_implementado y nunca en revision_pendiente'
);

select is(
  (select count(*)::int from public.processing_events where run_id = (select id from public.processing_runs where video_id = 'd5555555-5555-5555-5555-555555555551' limit 1) and to_status = 'paso_no_implementado'),
  1,
  'se registra evento paso_no_implementado en processing_events'
);

select is(
  (select count(*)::int from public.claim_next_job('w-stub-2', 60, null)),
  0,
  'claim_next_job no vuelve a reclamar una corrida en paso_no_implementado'
);

-- 5. RLS en video_frames: Usuario A ve su frame con geom SRID 4326; Usuario B no ve nada
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd1111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select extensions.ST_SRID(geom) from public.video_frames where video_id = 'd5555555-5555-5555-5555-555555555551' limit 1),
  4326,
  'usuario A lee video_frames con geometría PostGIS EPSG:4326'
);

select set_config('request.jwt.claim.sub', 'd2222222-2222-2222-2222-222222222222', true);

select is(
  (select count(*)::int from public.video_frames where video_id = 'd5555555-5555-5555-5555-555555555551'),
  0,
  'usuario B no puede leer video_frames de Org A por RLS'
);

-- 6. Retiro de NMEA, quality_config, file_size_bytes/is_uploaded_evidence y fail_job no recuperable
select set_config('request.jwt.claim.sub', 'd1111111-1111-1111-1111-111111111111', true);

select is(
  (select is_uploaded_evidence from public.video_frames where video_id = 'd5555555-5555-5555-5555-555555555551' limit 1),
  false,
  'video_frames inicia con is_uploaded_evidence = false mientras vive en caché local'
);

select throws_ok(
  $$update public.surveys set gps_source = 'nmea' where id = 'd4444444-4444-4444-4444-444444444441'$$,
  '23514',
  null,
  'surveys rechaza gps_source = nmea'
);

update public.surveys
set quality_config = jsonb_build_object('min_blur_variance', 45, 'max_brightness_mean', 220)
where id = 'd4444444-4444-4444-4444-444444444441';

select is(
  (select (quality_config->>'min_blur_variance')::int from public.surveys where id = 'd4444444-4444-4444-4444-444444444441'),
  45,
  'surveys almacena quality_config con umbrales configurables'
);

reset role;
set local role service_role;

do $$
declare
  v_survey2 uuid := 'd4444444-4444-4444-4444-444444444449';
  v_video2 uuid := 'd5555555-5555-5555-5555-555555555559';
  v_run2 uuid := 'd6666666-6666-6666-6666-666666666669';
  v_job2 public.processing_jobs%rowtype;
begin
  insert into public.surveys (id, org_id, route_id, direction, survey_date, created_by)
  values (v_survey2, 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'd3333333-3333-3333-3333-333333333331', 'ascendente', '2026-12-09', 'd1111111-1111-1111-1111-111111111111');

  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, upload_status, uploaded_by)
  values (v_video2, 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', v_survey2, 1, 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/s/missing.mp4', 'missing.mp4', 1024, 'uploaded', 'd1111111-1111-1111-1111-111111111111');

  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status)
  values (v_run2, 'daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', v_survey2, v_video2, '1.0', 'mock', '0.1.0', 'simulated', 'nonrec-test-key', 'en_cola');

  insert into public.processing_jobs (org_id, run_id, video_id, job_type, segment_index, idempotency_key, status)
  values ('daaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', v_run2, v_video2, 'validate_video', 0, 'nonrec-job-key', 'queued');

  select * into v_job2 from public.claim_next_job('w-404', 60, null);
  perform public.fail_job(v_job2.id, 'w-404', 'Archivo no encontrado en Storage: HTTP 404', 0, true);
end;
$$;

select is(
  (select status from public.processing_runs where id = 'd6666666-6666-6666-6666-666666666669'),
  'error_no_recuperable',
  'fail_job con p_non_recoverable lleva la corrida directo a error_no_recuperable'
);

select is(
  (select count(*)::int from public.claim_next_job('w-404-retry', 60, null)),
  0,
  'error_no_recuperable no vuelve a ser reclamado por ningún worker'
);

reset role;
select * from finish();
rollback;
