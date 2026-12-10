-- Auditoría 2026-12-10 — Tanda 2 (progresivas y GPS).
-- A-05: referencia lineal en SRID métrico (EPSG:32720), extrapolación desde el mojón más
--       cercano con su km y confianza none sin mojones.
-- A-04: el video de referencia de la calibración debe pertenecer al relevamiento.
-- M-07: con 2 mojones, si el sentido declarado contradice los datos, se bloquea el guardado.
-- M-06: la recalibración se aplica a corridas finalizadas y a las que estaban en curso.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(19);

-- Punto (lon, lat) a partir de un origen en lon/lat más un desplazamiento en metros UTM 20S.
create function pg_temp.pt(p_lon0 float8, p_lat0 float8, p_dx float8, p_dy float8)
returns extensions.geometry
language sql
as $$
  select extensions.ST_Transform(
    extensions.ST_Translate(
      extensions.ST_Transform(extensions.ST_SetSRID(extensions.ST_MakePoint(p_lon0, p_lat0), 4326), 32720),
      p_dx, p_dy
    ),
    4326
  );
$$;

create function pg_temp.km(p_route uuid, p_pt extensions.geometry)
returns numeric
language sql
as $$
  select chainage_km
  from public.project_point_on_route(p_route, extensions.ST_X(p_pt), extensions.ST_Y(p_pt));
$$;

create function pg_temp.conf(p_route uuid, p_pt extensions.geometry)
returns text
language sql
as $$
  select position_confidence
  from public.project_point_on_route(p_route, extensions.ST_X(p_pt), extensions.ST_Y(p_pt));
$$;

do $$
declare
  v_org uuid := 'a1500000-0000-4000-8000-0000000000a1';
  v_admin uuid := 'a1500000-0000-4000-8000-0000000000b1';
  v_op uuid := 'a1500000-0000-4000-8000-0000000000b2';
  v_route_l uuid := 'a1500000-0000-4000-8000-0000000000c1';
  v_route_far uuid := 'a1500000-0000-4000-8000-0000000000c2';
  v_route_one uuid := 'a1500000-0000-4000-8000-0000000000c3';
  v_route_none uuid := 'a1500000-0000-4000-8000-0000000000c4';
  v_survey uuid := 'a1500000-0000-4000-8000-0000000000d1';
  v_survey_fin uuid := 'a1500000-0000-4000-8000-0000000000d2';
  v_survey_run uuid := 'a1500000-0000-4000-8000-0000000000d3';
  v_video uuid := 'a1500000-0000-4000-8000-0000000000e1';
  v_video_fin uuid := 'a1500000-0000-4000-8000-0000000000e2';
  v_video_run uuid := 'a1500000-0000-4000-8000-0000000000e3';
  v_run_fin uuid := 'a1500000-0000-4000-8000-0000000000f2';
  v_run_run uuid := 'a1500000-0000-4000-8000-0000000000f3';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values
    (v_admin, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't2_admin@test.local', 'hash', now(), now(), now(), '', '', '', ''),
    (v_op, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't2_op@test.local', 'hash', now(), now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.organizations (id, name, slug) values (v_org, 'T2 Org', 't2-org');
  insert into public.organization_members (org_id, user_id, role) values
    (v_org, v_admin, 'admin'),
    (v_org, v_op, 'operator');

  -- Eje en L: 1 km al norte y 1 km al este, en lat -34.
  insert into public.routes (id, org_id, code, name, axis_geom, off_route_threshold_m) values
    (v_route_l, v_org, 'T2-L', 'Eje en L',
      extensions.ST_MakeLine(array[pg_temp.pt(-64, -34, 0, 0), pg_temp.pt(-64, -34, 0, 1000), pg_temp.pt(-64, -34, 1000, 1000)]),
      30.0),
    (v_route_far, v_org, 'T2-FAR', 'Eje recto 20 km',
      extensions.ST_MakeLine(pg_temp.pt(-64, -31, 0, 0), pg_temp.pt(-64, -31, 0, 20000)),
      30.0),
    (v_route_one, v_org, 'T2-ONE', 'Eje con un mojón',
      extensions.ST_MakeLine(pg_temp.pt(-63, -32, 0, 0), pg_temp.pt(-63, -32, 0, 20000)),
      30.0),
    (v_route_none, v_org, 'T2-NONE', 'Eje sin mojones',
      extensions.ST_MakeLine(pg_temp.pt(-62, -33, 0, 0), pg_temp.pt(-62, -33, 0, 5000)),
      30.0),
    ('a1500000-0000-4000-8000-0000000000c5', v_org, 'T2-L2', 'Eje en L con mojón en la esquina',
      extensions.ST_MakeLine(array[pg_temp.pt(-65, -34, 0, 0), pg_temp.pt(-65, -34, 0, 1000), pg_temp.pt(-65, -34, 1000, 1000)]),
      30.0);

  insert into public.route_milestones (org_id, route_id, km, label, geom, created_by) values
    (v_org, v_route_l, 0.000, 'km 0', pg_temp.pt(-64, -34, 0, 0), v_admin),
    (v_org, v_route_l, 2.000, 'km 2', pg_temp.pt(-64, -34, 1000, 1000), v_admin),
    (v_org, v_route_far, 100.000, 'km 100', pg_temp.pt(-64, -31, 0, 2000), v_admin),
    (v_org, v_route_far, 101.000, 'km 101', pg_temp.pt(-64, -31, 0, 3000), v_admin),
    (v_org, v_route_one, 50.000, 'km 50', pg_temp.pt(-63, -32, 0, 10000), v_admin),
    (v_org, 'a1500000-0000-4000-8000-0000000000c5', 1.000, 'esquina', pg_temp.pt(-65, -34, 0, 1000), v_admin);

  insert into public.surveys (id, org_id, route_id, direction, survey_date, created_by) values
    (v_survey, v_org, v_route_far, 'ascendente', '2026-12-01', v_op),
    (v_survey_fin, v_org, v_route_far, 'ascendente', '2026-12-01', v_op),
    (v_survey_run, v_org, v_route_far, 'ascendente', '2026-12-01', v_op);

  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status, uploaded_by) values
    (v_video, v_org, v_survey, 1, 'org/t2/a.mp4', 'a.mp4', 10, repeat('a', 64), 'uploaded', v_op),
    (v_video_fin, v_org, v_survey_fin, 1, 'org/t2/b.mp4', 'b.mp4', 10, repeat('b', 64), 'uploaded', v_op),
    (v_video_run, v_org, v_survey_run, 1, 'org/t2/c.mp4', 'c.mp4', 10, repeat('c', 64), 'uploaded', v_op);

  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status, created_at) values
    (v_run_fin, v_org, v_survey_fin, v_video_fin, '1.0', 'rfdetr', '0.1.0', 'verified', 't2-run-fin', 'finalizado', now() - interval '1 hour'),
    (v_run_run, v_org, v_survey_run, v_video_run, '1.0', 'rfdetr', '0.1.0', 'verified', 't2-run-run', 'procesando', now() - interval '1 hour');

  insert into public.processing_jobs (org_id, run_id, video_id, job_type, segment_index, idempotency_key, status, available_at) values
    (v_org, v_run_fin, v_video_fin, 'recalculate_chainage', 0, 't2-recalc-fin', 'queued', now() - interval '1 minute');

  insert into public.processing_jobs (org_id, run_id, video_id, job_type, segment_index, idempotency_key, status, locked_by, attempts, lease_expires_at) values
    (v_org, v_run_run, v_video_run, 'extract_frames', 0, 't2-extract-run', 'running', 'w-t2', 1, now() + interval '5 minutes');
end;
$$;

-- A-05 (a): eje quebrado en L. La esquina está en la mitad del recorrido (km 1,000).
select ok(
  abs(pg_temp.km('a1500000-0000-4000-8000-0000000000c1', pg_temp.pt(-64, -34, 0, 1000)) - 1.000) < 0.005,
  'A-05: en un eje en L la esquina queda en km 1,000 (fracción métrica, no en grados)'
);
select ok(
  abs(pg_temp.km('a1500000-0000-4000-8000-0000000000c1', pg_temp.pt(-64, -34, 500, 1000)) - 1.500) < 0.005,
  'A-05: a mitad del tramo este de la L la progresiva es km 1,500'
);
select ok(
  (select abs(axis_fraction - 0.5) < 0.002 from public.route_milestones
   where route_id = 'a1500000-0000-4000-8000-0000000000c5' and km = 1.000),
  'A-05: el mojón en la esquina de una L guarda axis_fraction 0,5 (métrica)'
);

update public.routes
set axis_geom = extensions.ST_MakeLine(array[
  pg_temp.pt(-65, -34, 0, -1000), pg_temp.pt(-65, -34, 0, 1000), pg_temp.pt(-65, -34, 1000, 1000)])
where id = 'a1500000-0000-4000-8000-0000000000c5';

select ok(
  (select abs(axis_fraction - (2.0 / 3.0)) < 0.002 from public.route_milestones
   where route_id = 'a1500000-0000-4000-8000-0000000000c5' and km = 1.000),
  'A-05: al cambiar el eje, la fracción del mojón se recalcula en métrico (2/3)'
);

-- A-05 (b): fuera del rango de mojones se extrapola desde el mojón más cercano con su km.
select ok(
  abs(pg_temp.km('a1500000-0000-4000-8000-0000000000c2', pg_temp.pt(-64, -31, 0, 1998)) - 99.998) < 0.005,
  'A-05: 2 m antes del mojón km 100 da km 99,998 (antes daba ~2,0 desde el inicio del eje)'
);
select is(
  pg_temp.conf('a1500000-0000-4000-8000-0000000000c2', pg_temp.pt(-64, -31, 0, 1998)),
  'C',
  'A-05: la extrapolación fuera de los mojones tiene confianza C'
);
select ok(
  abs(pg_temp.km('a1500000-0000-4000-8000-0000000000c2', pg_temp.pt(-64, -31, 0, 10000)) - 108.000) < 0.01,
  'A-05: 7 km después del mojón km 101 da km 108,0'
);
select ok(
  abs(pg_temp.km('a1500000-0000-4000-8000-0000000000c2', pg_temp.pt(-64, -31, 0, 2500)) - 100.500) < 0.005
     and pg_temp.conf('a1500000-0000-4000-8000-0000000000c2', pg_temp.pt(-64, -31, 0, 2500)) = 'B',
  'A-05: entre mojones se interpola con confianza B'
);
select ok(
  abs(pg_temp.km('a1500000-0000-4000-8000-0000000000c3', pg_temp.pt(-63, -32, 0, 12000)) - 52.000) < 0.01
     and pg_temp.conf('a1500000-0000-4000-8000-0000000000c3', pg_temp.pt(-63, -32, 0, 12000)) = 'C',
  'A-05: con un solo mojón se extrapola desde su km (C)'
);
select ok(
  pg_temp.km('a1500000-0000-4000-8000-0000000000c4', pg_temp.pt(-62, -33, 0, 2500)) is null
     and pg_temp.conf('a1500000-0000-4000-8000-0000000000c4', pg_temp.pt(-62, -33, 0, 2500)) = 'none',
  'A-05: sin mojones de ruta la progresiva es nula con confianza none'
);

-- A-04 y M-07: guardado de la calibración como operador.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1500000-0000-4000-8000-0000000000b2', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select throws_like(
  $$select public.save_survey_chainage_calibration(
      'a1500000-0000-4000-8000-0000000000d1'::uuid, 'ascendente',
      '[{"slot":"A","km":10.0,"method":"video_time","video_time_seconds":10,"track_distance_m":100}]'::jsonb,
      1.0, 0.0, null, false, 0.05, 50.0, '[]'::jsonb, null,
      'a1500000-0000-4000-8000-0000000000e2'::uuid, false)$$,
  '%video de referencia%',
  'A-04: el video de referencia debe pertenecer al relevamiento'
);

select throws_like(
  $$select public.save_survey_chainage_calibration(
      'a1500000-0000-4000-8000-0000000000d1'::uuid, 'ascendente',
      '[{"slot":"A","km":10.0,"method":"video_time","video_time_seconds":10,"track_distance_m":100},
        {"slot":"B","km":9.0,"method":"video_time","video_time_seconds":60,"track_distance_m":1100}]'::jsonb,
      1.0, 0.0, null, false, 0.05, 50.0, '[]'::jsonb, null,
      'a1500000-0000-4000-8000-0000000000e1'::uuid, false)$$,
  '%sentido%',
  'M-07: declarado ascendente con km que baja: se bloquea el guardado'
);

select lives_ok(
  $$select public.save_survey_chainage_calibration(
      'a1500000-0000-4000-8000-0000000000d1'::uuid, 'descendente',
      '[{"slot":"A","km":10.0,"method":"video_time","video_time_seconds":10,"track_distance_m":100},
        {"slot":"B","km":9.0,"method":"video_time","video_time_seconds":60,"track_distance_m":1100}]'::jsonb,
      1.0, 0.0, null, false, 0.05, 50.0, '[]'::jsonb, null,
      'a1500000-0000-4000-8000-0000000000e1'::uuid, false)$$,
  'M-07: el mismo par de mojones con sentido descendente se guarda'
);

-- M-06: una corrida en curso no recibe el recálculo al guardar...
select lives_ok(
  $$select public.save_survey_chainage_calibration(
      'a1500000-0000-4000-8000-0000000000d3'::uuid, 'ascendente',
      '[{"slot":"A","km":10.0,"method":"video_time","video_time_seconds":10}]'::jsonb,
      1.0, 0.0, null, false, 0.05, 50.0, '[]'::jsonb, null,
      'a1500000-0000-4000-8000-0000000000e3'::uuid, true)$$,
  'M-06: se guarda una calibración mientras la corrida está procesando'
);

reset role;

select is(
  (select count(*)::int from public.processing_jobs
   where run_id = 'a1500000-0000-4000-8000-0000000000f3' and job_type = 'recalculate_chainage'),
  0,
  'M-06: mientras la corrida está en curso todavía no se encola el recálculo'
);

-- ...pero sí al terminar, porque la calibración activa es posterior al inicio de la corrida.
select lives_ok(
  $$select public.complete_job(
      (select id from public.processing_jobs where idempotency_key = 't2-extract-run'),
      'w-t2', '[]'::jsonb, 'revision_pendiente', null)$$,
  'M-06: la corrida en curso termina'
);
select is(
  (select count(*)::int from public.processing_jobs
   where run_id = 'a1500000-0000-4000-8000-0000000000f3' and job_type = 'recalculate_chainage'),
  1,
  'M-06: al cerrar la corrida se encola el recálculo con la calibración nueva'
);

-- M-06: un recalculate_chainage sobre una corrida finalizada se puede tomar y completar.
select is(
  (select run_id from public.claim_next_job('w-t2-fin', 60, array['recalculate_chainage'])
   where run_id = 'a1500000-0000-4000-8000-0000000000f2'),
  'a1500000-0000-4000-8000-0000000000f2'::uuid,
  'M-06: claim_next_job entrega recalculate_chainage de una corrida finalizada'
);
select lives_ok(
  $$select public.complete_job(
      (select id from public.processing_jobs where idempotency_key = 't2-recalc-fin'),
      'w-t2-fin', '[]'::jsonb, 'finalizado', null)$$,
  'M-06: el recálculo de una corrida finalizada se completa'
);

select * from finish();
rollback;
