begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(6);

do $$
declare
  v_org_a uuid := '2aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_org_b uuid := '2bbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  v_user_a uuid := '21111111-1111-1111-1111-111111111111';
  v_user_b uuid := '22222222-2222-2222-2222-222222222222';
  v_route_a uuid := '23333333-3333-3333-3333-333333333331';
  v_survey_a uuid := '24444444-4444-4444-4444-444444444441';
  v_video_a uuid := '25555555-5555-5555-5555-555555555551';
  v_run_a uuid := '26666666-6666-6666-6666-666666666661';
  v_frame_a uuid := '27777777-7777-7777-7777-777777777771';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_user_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'paint_a@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_user_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'paint_b@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values
    (v_org_a, 'Paint Org A', 'paint-org-a'),
    (v_org_b, 'Paint Org B', 'paint-org-b');

  insert into public.organization_members (org_id, user_id, role) values
    (v_org_a, v_user_a, 'admin'),
    (v_org_b, v_user_b, 'admin');

  insert into public.routes (id, org_id, code, name) values
    (v_route_a, v_org_a, 'PA-1', 'Ruta Pintura');

  insert into public.surveys (id, org_id, route_id, direction, survey_date, created_by) values
    (v_survey_a, v_org_a, v_route_a, 'ascendente', '2026-12-09', v_user_a);

  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, upload_status, uploaded_by) values
    (v_video_a, v_org_a, v_survey_a, 1, 'org/s/v.mov', 'v.mov', 1024, 'uploaded', v_user_a);

  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    (v_run_a, v_org_a, v_survey_a, v_video_a, '1.0', 'mock', '0.1.0', 'simulated', 'paint-run-key', 'revision_pendiente');

  insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256) values
    (v_frame_a, v_org_a, v_survey_a, v_video_a, v_run_a, 1000, 1000, 1000, 'org/s/r/f.jpg', repeat('d', 64));

  insert into public.frame_paint_metrics (org_id, survey_id, video_id, run_id, frame_id, mask_width, mask_height, mask_zlib, mask_sha256, edge_line_continuity_pct, center_line_continuity_pct, other_marking_continuity_pct, is_simulated, model_name, model_version, license_status)
  values
    (v_org_a, v_survey_a, v_video_a, v_run_a, v_frame_a, 160, 90, E'\\x789c', repeat('e', 64), 82.5, 64.0, 12.0, true, 'mock', '0.1.0', 'simulated');

  insert into public.paint_segment_aggregates (org_id, survey_id, route_id, run_id, direction, segment_km_start, segment_km_end, segment_length_m, marking_type, avg_visible_continuity_pct, frames_count, is_simulated, model_name, model_version)
  values
    (v_org_a, v_survey_a, v_route_a, v_run_a, 'ascendente', 10.000, 10.100, 100, 'borde', 82.5, 4, true, 'mock', '0.1.0');
end;
$$;

-- 1. Constraints de rango 0..100 y clase
select throws_ok(
  $$insert into public.paint_segment_aggregates (org_id, survey_id, route_id, run_id, direction, segment_km_start, segment_km_end, segment_length_m, marking_type, avg_visible_continuity_pct, frames_count, is_simulated, model_name, model_version)
    values ('2aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '24444444-4444-4444-4444-444444444441', '23333333-3333-3333-3333-333333333331', '26666666-6666-6666-6666-666666666661', 'ascendente', 10.100, 10.200, 100, 'borde', 150.0, 2, true, 'mock', '0.1.0')$$,
  null,
  null,
  'rechaza continuidad visible estimada > 100%'
);

select throws_ok(
  $$insert into public.paint_segment_aggregates (org_id, survey_id, route_id, run_id, direction, segment_km_start, segment_km_end, segment_length_m, marking_type, avg_visible_continuity_pct, frames_count, is_simulated, model_name, model_version)
    values ('2aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '24444444-4444-4444-4444-444444444441', '23333333-3333-3333-3333-333333333331', '26666666-6666-6666-6666-666666666661', 'ascendente', 10.100, 10.200, 100, 'invalida', 50.0, 2, true, 'mock', '0.1.0')$$,
  null,
  null,
  'rechaza marking_type inválido'
);

-- 2. RLS por organización
set local role authenticated;
select set_config('request.jwt.claim.sub', '21111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select count(*)::int from public.frame_paint_metrics where run_id = '26666666-6666-6666-6666-666666666661'),
  1,
  'Org A ve sus métricas de pintura por fotograma'
);
select is(
  (select count(*)::int from public.paint_segment_aggregates where run_id = '26666666-6666-6666-6666-666666666661'),
  1,
  'Org A ve sus agregados de pintura por tramo'
);

select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);

select is(
  (select count(*)::int from public.frame_paint_metrics where run_id = '26666666-6666-6666-6666-666666666661'),
  0,
  'Org B no ve métricas de pintura de Org A'
);
select is(
  (select count(*)::int from public.paint_segment_aggregates where run_id = '26666666-6666-6666-6666-666666666661'),
  0,
  'Org B no ve agregados de pintura de Org A'
);

select * from finish();
rollback;
