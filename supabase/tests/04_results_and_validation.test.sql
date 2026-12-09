begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(12);

do $$
declare
  v_org_a uuid := 'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := 'ebbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_user_a uuid := 'e1111111-1111-1111-1111-111111111111';
  v_user_b uuid := 'e2222222-2222-2222-2222-222222222222';
  v_route_a uuid := 'e3333333-3333-3333-3333-333333333331';
  v_survey_a uuid := 'e4444444-4444-4444-4444-444444444441';
  v_video_a uuid := 'e5555555-5555-5555-5555-555555555551';
  v_run_a uuid := 'e6666666-6666-6666-6666-666666666661';
  v_frame_a uuid := 'e7777777-7777-7777-7777-777777777771';
  v_obs_1 uuid := 'e8888888-8888-8888-8888-888888888881';
  v_obs_2 uuid := 'e8888888-8888-8888-8888-888888888882';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_user_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'val_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_user_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'val_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'Val Org A', 'val-org-a'),
    (v_org_b, 'Val Org B', 'val-org-b');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_user_a, 'validator'),
    (v_org_b, v_user_b, 'validator');

  insert into public.routes (id, org_id, code, name) values
    (v_route_a, v_org_a, 'VA-1', 'Ruta Val A');

  insert into public.surveys (id, org_id, route_id, direction, survey_date, gps_source, track_geom, created_by)
  values (
    v_survey_a, v_org_a, v_route_a, 'ascendente', '2026-12-09', 'gpx',
    extensions.ST_GeomFromText('LINESTRING(-64.1880 -31.4200, -64.1880 -31.4190)', 4326),
    v_user_a
  );

  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, duration_seconds, upload_status, uploaded_by)
  values (v_video_a, v_org_a, v_survey_a, 1, 'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/s/v.mp4', 'v.mp4', 4096, 60.0, 'uploaded', v_user_a);

  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status, detections_count)
  values (v_run_a, v_org_a, v_survey_a, v_video_a, '1.0', 'mock', '0.1.0', 'simulated', 'val-run-key', 'revision_pendiente', 2);

  insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256, width, height, is_uploaded_evidence, geom, position_confidence)
  values (
    v_frame_a, v_org_a, v_survey_a, v_video_a, v_run_a,
    1000, 1000, 1000, 'eaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/s/r/f.jpg', repeat('c', 64), 640, 480, true,
    extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1880, -31.4195), 4326), 'B'
  );

  insert into public.observations (id, org_id, survey_id, video_id, run_id, frame_id, detection_index, indicator_group, class_code, proposed_severity, confidence, bbox, geom, chainage_km, chainage_is_estimated, position_confidence, model_name, model_version)
  values
    (v_obs_1, v_org_a, v_survey_a, v_video_a, v_run_a, v_frame_a, 0, 'fisuras', 'fisura_longitudinal', 'media', 0.85, '{"x":10,"y":20,"w":30,"h":40}'::jsonb, extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1880, -31.4198), 4326), 10.100, true, 'B', 'mock', '0.1.0'),
    (v_obs_2, v_org_a, v_survey_a, v_video_a, v_run_a, v_frame_a, 1, 'baches', 'bache', 'alta', 0.91, '{"x":50,"y":60,"w":40,"h":40}'::jsonb, extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1880, -31.4192), 4326), 10.200, true, 'B', 'mock', '0.1.0');
end;
$$;

-- 1. Usuario A ve las 2 observaciones y la traza GeoJSON; Usuario B no ve nada
set local role authenticated;
select set_config('request.jwt.claim.sub', 'e1111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select count(*)::int from public.observations_map_view where run_id = 'e6666666-6666-6666-6666-666666666661'),
  2,
  'usuario A ve 2 observaciones en observations_map_view'
);
select is(
  (select get_survey_track_geojson('e4444444-4444-4444-4444-444444444441')->>'type'),
  'LineString',
  'get_survey_track_geojson devuelve LineString para usuario A'
);

select set_config('request.jwt.claim.sub', 'e2222222-2222-2222-2222-222222222222', true);

select is(
  (select count(*)::int from public.observations_map_view where run_id = 'e6666666-6666-6666-6666-666666666661'),
  0,
  'usuario B no ve observaciones de Org A por RLS'
);
select is(
  public.get_survey_track_geojson('e4444444-4444-4444-4444-444444444441'),
  null,
  'get_survey_track_geojson devuelve null para usuario B'
);
select throws_ok(
  $$select * from public.validate_observation('e8888888-8888-8888-8888-888888888881'::uuid, 'confirmado')$$,
  null,
  null,
  'usuario B no puede validar observaciones de Org A'
);

-- 2. Usuario A valida observacion 1 (confirmado) -> corrida sigue en revision_pendiente
select set_config('request.jwt.claim.sub', 'e1111111-1111-1111-1111-111111111111', true);

select is(
  (select decision from public.validate_observation('e8888888-8888-8888-8888-888888888881'::uuid, 'confirmado', null, 'alta', 'Confirmado en campo')),
  'confirmado',
  'validate_observation inserta decision confirmado'
);
select is(
  (select status from public.processing_runs where id = 'e6666666-6666-6666-6666-666666666661'),
  'revision_pendiente',
  'validar 1 de 2 mantiene corrida en revision_pendiente'
);

-- 3. Segunda validacion sobre obs 1 (corregido) acumula historial sin editar obs ni borrar la previa
select is(
  (select validation_status from public.observations_map_view where id = 'e8888888-8888-8888-8888-888888888881'),
  'confirmado',
  'observations_map_view refleja primera decision antes de corregir'
);

select is(
  (select count(*)::int from public.observation_validations where observation_id = 'e8888888-8888-8888-8888-888888888881'),
  1,
  'observation_validations conserva 1 registro inicial'
);

-- Validar observacion 1 como corregido (debe exigir clase) y luego observacion 2 -> finalizado
select throws_ok(
  $$select * from public.validate_observation('e8888888-8888-8888-8888-888888888881'::uuid, 'corregido', null, 'media', 'sin clase')$$,
  null,
  null,
  'corregido exige clase corregida'
);

do $$
begin
  perform public.validate_observation(
    'e8888888-8888-8888-8888-888888888881'::uuid,
    'corregido',
    'piel_de_cocodrilo',
    'alta',
    'Reclasificado'
  );
end;
$$;

select is(
  (select effective_class_code from public.observations_map_view where id = 'e8888888-8888-8888-8888-888888888881'),
  'piel_de_cocodrilo',
  'segunda validacion actualiza clase efectiva sin modificar observations'
);

do $$
begin
  perform public.validate_observation(
    'e8888888-8888-8888-8888-888888888882'::uuid,
    'rechazado',
    null,
    null,
    'Sombra de árbol'
  );
end;
$$;

select is(
  (select status from public.processing_runs where id = 'e6666666-6666-6666-6666-666666666661'),
  'finalizado',
  'validar todas las observaciones pasa la corrida a finalizado'
);

reset role;
select * from finish();
rollback;
