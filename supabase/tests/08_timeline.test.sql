begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(8);

do $$
declare
  v_org_a uuid := '3aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := '3bbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_user_a uuid := '31111111-1111-1111-1111-111111111111';
  v_user_b uuid := '32222222-2222-2222-2222-222222222222';
  v_route_a uuid := '33333333-3333-3333-3333-333333333331';
  v_s1 uuid := '34444444-4444-4444-4444-444444444401';
  v_s2 uuid := '34444444-4444-4444-4444-444444444402';
  v_s3 uuid := '34444444-4444-4444-4444-444444444403';
  v_v1 uuid := '35555555-5555-5555-5555-555555555501';
  v_v2 uuid := '35555555-5555-5555-5555-555555555502';
  v_v3 uuid := '35555555-5555-5555-5555-555555555503';
  v_r1 uuid := '36666666-6666-6666-6666-666666666601';
  v_r2 uuid := '36666666-6666-6666-6666-666666666602';
  v_r3 uuid := '36666666-6666-6666-6666-666666666603';
  v_f1 uuid := '37777777-7777-7777-7777-777777777701';
  v_f2 uuid := '37777777-7777-7777-7777-777777777702';
  v_f3 uuid := '37777777-7777-7777-7777-777777777703';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_user_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tl_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_user_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tl_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'Timeline Org A', 'tl-org-a'),
    (v_org_b, 'Timeline Org B', 'tl-org-b');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_user_a, 'admin'),
    (v_org_b, v_user_b, 'admin');

  insert into public.routes (id, org_id, code, name) values
    (v_route_a, v_org_a, 'RP-34-TL', 'Ruta Línea de Tiempo');

  -- Tres relevamientos en fechas distintas
  insert into public.surveys (id, org_id, route_id, km_from, km_to, direction, survey_date, created_by) values
    (v_s1, v_org_a, v_route_a, 10.000, 10.300, 'ascendente', '2026-01-15', v_user_a),
    (v_s2, v_org_a, v_route_a, 10.000, 10.300, 'ascendente', '2026-03-15', v_user_a),
    (v_s3, v_org_a, v_route_a, 10.000, 10.300, 'ascendente', '2026-05-15', v_user_a);

  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, upload_status, uploaded_by) values
    (v_v1, v_org_a, v_s1, 1, 'org/s1/v.mov', 'v1.mov', 1000, 'uploaded', v_user_a),
    (v_v2, v_org_a, v_s2, 1, 'org/s2/v.mov', 'v2.mov', 1000, 'uploaded', v_user_a),
    (v_v3, v_org_a, v_s3, 1, 'org/s3/v.mov', 'v3.mov', 1000, 'uploaded', v_user_a);

  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    (v_r1, v_org_a, v_s1, v_v1, '1.0', 'mock', '0.1.0', 'simulated', 'tl-r1', 'revision_pendiente'),
    (v_r2, v_org_a, v_s2, v_v2, '1.0', 'mock', '0.1.0', 'simulated', 'tl-r2', 'revision_pendiente'),
    (v_r3, v_org_a, v_s3, v_v3, '1.0', 'mock', '0.1.0', 'simulated', 'tl-r3', 'revision_pendiente');

  insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256, is_uploaded_evidence, geom, chainage_km, position_confidence) values
    (v_f1, v_org_a, v_s1, v_v1, v_r1, 1000, 1000, 1000, 'org/s1/f1.jpg', repeat('1', 64), true, extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1800, -31.4200), 4326), 10.150, 'B'),
    (v_f2, v_org_a, v_s2, v_v2, v_r2, 1000, 1000, 1000, 'org/s2/f2.jpg', repeat('2', 64), true, extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1800, -31.4200), 4326), 10.155, 'B'),
    (v_f3, v_org_a, v_s3, v_v3, v_r3, 1000, 1000, 1000, 'org/s3/f3.jpg', repeat('3', 64), true, extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1803, -31.4200), 4326), 10.180, 'B');

  -- En tramo 10.100..10.200: fisura longitudinal crece y aparece bache en fecha 3
  insert into public.observations (org_id, survey_id, video_id, run_id, frame_id, detection_index, indicator_group, class_code, proposed_severity, confidence, bbox, geom, chainage_km, position_confidence, model_name, model_version) values
    (v_org_a, v_s1, v_v1, v_r1, v_f1, 0, 'fisuras', 'fisura_longitudinal', 'baja', 0.72, '{"x":1,"y":1,"w":10,"h":10}'::jsonb, extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1800, -31.4200), 4326), 10.150, 'B', 'mock', '0.1.0'),
    (v_org_a, v_s3, v_v3, v_r3, v_f3, 0, 'fisuras', 'fisura_longitudinal', 'alta', 0.85, '{"x":1,"y":1,"w":10,"h":10}'::jsonb, extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1803, -31.4200), 4326), 10.160, 'B', 'mock', '0.1.0'),
    (v_org_a, v_s3, v_v3, v_r3, v_f3, 1, 'baches', 'bache', 'alta', 0.90, '{"x":2,"y":2,"w":20,"h":20}'::jsonb, extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1803, -31.4200), 4326), 10.180, 'B', 'mock', '0.1.0');

  -- Pintura empeora de 90% a 40% en tramo 10.100
  insert into public.paint_segment_aggregates (org_id, survey_id, route_id, run_id, direction, segment_km_start, segment_km_end, segment_length_m, marking_type, avg_visible_continuity_pct, frames_count, is_simulated, model_name, model_version) values
    (v_org_a, v_s1, v_route_a, v_r1, 'ascendente', 10.100, 10.200, 100, 'borde', 90.0, 5, true, 'mock', '0.1.0'),
    (v_org_a, v_s2, v_route_a, v_r2, 'ascendente', 10.100, 10.200, 100, 'borde', 72.0, 5, true, 'mock', '0.1.0'),
    (v_org_a, v_s3, v_route_a, v_r3, 'ascendente', 10.100, 10.200, 100, 'borde', 40.0, 5, true, 'mock', '0.1.0');
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '31111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  jsonb_array_length(public.get_route_timeline_data('33333333-3333-3333-3333-333333333331', 'ascendente', 100)->'surveys'),
  3,
  'get_route_timeline_data devuelve los 3 relevamientos cronológicos'
);
select is(
  (public.get_route_timeline_data('33333333-3333-3333-3333-333333333331', 'ascendente', 100)->'surveys'->0->>'survey_date'),
  '2026-01-15',
  'primer relevamiento en orden cronológico es 2026-01-15'
);
select is(
  jsonb_array_length(public.get_route_timeline_data('33333333-3333-3333-3333-333333333331', 'ascendente', 100)->'pavement_segments'),
  2,
  'get_route_timeline_data agrupa observaciones en segmentos de 100 m'
);
select is(
  jsonb_array_length(public.get_route_timeline_data('33333333-3333-3333-3333-333333333331', 'ascendente', 100)->'paint_segments'),
  3,
  'get_route_timeline_data devuelve los agregados de pintura por fecha'
);
select is(
  (public.find_nearest_frame_for_chainage('34444444-4444-4444-4444-444444444401', 10.150)->>'frame_id'),
  '37777777-7777-7777-7777-777777777701',
  'find_nearest_frame_for_chainage encuentra el fotograma más cercano a la progresiva'
);
select is(
  (public.find_nearest_frame_for_chainage('34444444-4444-4444-4444-444444444403', 10.175)->>'chainage_diff_m')::numeric,
  5.00,
  'find_nearest_frame_for_chainage calcula diferencia en metros respecto al km pedido'
);

-- RLS Org B
select set_config('request.jwt.claim.sub', '32222222-2222-2222-2222-222222222222', true);

select is(
  public.get_route_timeline_data('33333333-3333-3333-3333-333333333331', 'ascendente', 100),
  null,
  'Org B recibe null en get_route_timeline_data de ruta ajena'
);
select is(
  public.find_nearest_frame_for_chainage('34444444-4444-4444-4444-444444444401', 10.150),
  null,
  'Org B recibe null en find_nearest_frame_for_chainage de relevamiento ajeno'
);

select * from finish();
rollback;
