-- Validación amigable para muchos deterioros: métodos (individual, grilla, zona),
-- «No revisado» al cerrar la revisión y umbrales de bandeja calculados por organización.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(40);

do $$
declare
  v_org uuid := 'b2000000-0000-4000-8000-0000000000a1';
  v_orgb uuid := 'b2000000-0000-4000-8000-0000000000b1';
  v_users uuid[] := array[
    'b2000000-0000-4000-8000-000000000001'::uuid,  -- validador A
    'b2000000-0000-4000-8000-000000000002'::uuid,  -- operador A
    'b2000000-0000-4000-8000-000000000003'::uuid   -- validador B
  ];
  i int;
  v_conf numeric;
  v_dec text;
begin
  for i in 1..3 loop
    insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
    values (v_users[i], '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b20_' || i || '@test.local', 'x', now(), now(), now(), '', '', '', '');
  end loop;
  insert into public.organizations (id, name, slug) values (v_org, 'B20 Org', 'b20-org'), (v_orgb, 'B20 Org B', 'b20-org-b');
  insert into public.organization_members (org_id, user_id, role) values
    (v_org, v_users[1], 'validator'), (v_org, v_users[2], 'operator'), (v_orgb, v_users[3], 'validator');

  insert into public.routes (id, org_id, code, name, axis_geom) values
    ('b2000000-0000-4000-8000-00000000a0a1', v_org, 'B20-R', 'Ruta', extensions.ST_GeomFromText('LINESTRING(-64.0 -31.0, -64.0 -31.1)', 4326)),
    ('b2000000-0000-4000-8000-00000000b0b1', v_orgb, 'B20-RB', 'Ruta B', null);
  insert into public.surveys (id, org_id, route_id, direction, survey_date) values
    ('b2000000-0000-4000-8000-00000005a001', v_org, 'b2000000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-04-01'),
    ('b2000000-0000-4000-8000-00000005b001', v_orgb, 'b2000000-0000-4000-8000-00000000b0b1', 'ascendente', '2026-04-01');
  insert into public.survey_videos (id, org_id, survey_id, chapter_index, storage_path, original_filename, file_size_bytes, sha256, upload_status) values
    ('b2000000-0000-4000-8000-00000007a001', v_org, 'b2000000-0000-4000-8000-00000005a001', 1, v_org || '/s/v/o.mp4', 'o.mp4', 10, repeat('4', 64), 'uploaded'),
    ('b2000000-0000-4000-8000-00000007b001', v_orgb, 'b2000000-0000-4000-8000-00000005b001', 1, v_orgb || '/s/v/o.mp4', 'o.mp4', 10, repeat('4', 64), 'uploaded');
  insert into public.processing_runs (id, org_id, survey_id, video_id, pipeline_version, model_name, model_version, license_status, idempotency_key, status) values
    ('b2000000-0000-4000-8000-00000009a001', v_org, 'b2000000-0000-4000-8000-00000005a001', 'b2000000-0000-4000-8000-00000007a001', '1.0', 'rfdetr', '0.1.0', 'internal_review', 'b20-run', 'revision_pendiente'),
    ('b2000000-0000-4000-8000-00000009b001', v_orgb, 'b2000000-0000-4000-8000-00000005b001', 'b2000000-0000-4000-8000-00000007b001', '1.0', 'rfdetr', '0.1.0', 'internal_review', 'b20-run-b', 'revision_pendiente');
  insert into public.video_frames (id, org_id, survey_id, video_id, run_id, frame_index, timestamp_ms, survey_timestamp_ms, storage_path, sha256) values
    ('b2000000-0000-4000-8000-0000000fa001', v_org, 'b2000000-0000-4000-8000-00000005a001', 'b2000000-0000-4000-8000-00000007a001', 'b2000000-0000-4000-8000-00000009a001', 0, 0, 0, 'p', repeat('5', 64)),
    ('b2000000-0000-4000-8000-0000000fb001', v_orgb, 'b2000000-0000-4000-8000-00000005b001', 'b2000000-0000-4000-8000-00000007b001', 'b2000000-0000-4000-8000-00000009b001', 0, 0, 0, 'p', repeat('5', 64));

  -- Org A: 8 observaciones.
  --   ...a1..a3: baches a 1,000 / 1,010 / 1,022 km (huecos de 10 y 12 m) → zona válida con 15 m
  --   ...a4: bache a 1,050 (28 m después) · ...a5: fisura a 1,030
  --   ...a6..a8: grilla / individual / pendientes
  insert into public.observations (id, org_id, survey_id, video_id, run_id, frame_id, detection_index, indicator_group, class_code, confidence, bbox, chainage_km, model_name, model_version)
  select ('b2000000-0000-4000-8000-0000000ba00' || n)::uuid, v_org, 'b2000000-0000-4000-8000-00000005a001', 'b2000000-0000-4000-8000-00000007a001',
         'b2000000-0000-4000-8000-00000009a001', 'b2000000-0000-4000-8000-0000000fa001', n,
         case when n = 5 then 'fisuras' else 'baches' end,
         case when n = 5 then 'fisura_longitudinal' else 'bache' end,
         0.9, '{}', km, 'rfdetr', '0.1.0'
  from (values (1, 1.000), (2, 1.010), (3, 1.022), (4, 1.050), (5, 1.030), (6, 2.000), (7, 2.100), (8, 2.200)) as t(n, km);

  insert into public.reports (id, org_id, route_id, direction, date_from, date_to, title, client_name, scope_text) values
    ('b2000000-0000-4000-8000-0000000ea001', v_org, 'b2000000-0000-4000-8000-00000000a0a1', 'ascendente', '2026-03-01', '2026-05-01', 'Informe', 'C', 'a');

  -- Org B: 80 validaciones con confianzas conocidas (ver cálculo esperado en los tests de umbrales).
  for i in 0..79 loop
    if i < 30 then
      v_conf := 0.80 + i * 0.005;                     -- 30 altas, todas confirmadas
      v_dec := 'confirmado';
    elsif i < 40 then
      v_conf := 0.60 + (i - 30) * 0.01;               -- 0,60..0,69: confirmadas las pares
      v_dec := case when (i - 30) % 2 = 0 then 'confirmado' else 'rechazado' end;
    else
      v_conf := 0.26 + (i - 40) * 0.003;              -- 40 bajas: solo las 2 más altas confirmadas
      v_dec := case when i >= 78 then 'confirmado' else 'rechazado' end;
    end if;
    insert into public.observations (id, org_id, survey_id, video_id, run_id, frame_id, detection_index, indicator_group, class_code, confidence, bbox, model_name, model_version)
    values (('b2000000-0000-4000-8000-0000001' || lpad(i::text, 5, '0'))::uuid, v_orgb, 'b2000000-0000-4000-8000-00000005b001', 'b2000000-0000-4000-8000-00000007b001',
            'b2000000-0000-4000-8000-00000009b001', 'b2000000-0000-4000-8000-0000000fb001', i, 'baches', 'bache', v_conf, '{}', 'rfdetr', '0.1.0');
    insert into public.observation_validations (org_id, observation_id, decision, validated_by)
    values (v_orgb, ('b2000000-0000-4000-8000-0000001' || lpad(i::text, 5, '0'))::uuid, v_dec, v_users[3]);
  end loop;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);

-- ------------------------------------------------------------ individual (método por defecto)
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000001', true);
select is((select method from public.validate_observation('b2000000-0000-4000-8000-0000000ba007'::uuid, 'confirmado')), 'individual', 'validate_observation registra método individual por defecto');
select is((select validation_method from public.observations_with_status where id = 'b2000000-0000-4000-8000-0000000ba007'), 'individual', 'la vista expone el método de validación');
select throws_ok($$select public.validate_observation('b2000000-0000-4000-8000-0000000ba008'::uuid, 'no_revisado')$$, 'P0001', null, '«No revisado» no se asigna a mano');
select throws_ok($$select public.validate_observation('b2000000-0000-4000-8000-0000000ba008'::uuid, 'confirmado', null, null, null, 'cierre')$$, 'P0001', null, 'el método cierre no se usa a mano');
select throws_ok($$select public.validate_observation('b2000000-0000-4000-8000-0000000ba008'::uuid, 'rechazado', null, null, null, 'grilla')$$, 'P0001', null, 'la grilla solo confirma');
select throws_ok($$select public.validate_observation('b2000000-0000-4000-8000-0000000ba008'::uuid, 'confirmado', null, null, null, 'zona')$$, 'P0001', null, 'método zona exige una zona');

-- ------------------------------------------------------------ grilla
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000002', true);
select throws_ok($$select public.confirm_observations_grid(array['b2000000-0000-4000-8000-0000000ba006'::uuid])$$, 'P0001', null, 'operador: no confirma en grilla');
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000001', true);
select is(public.confirm_observations_grid(array['b2000000-0000-4000-8000-0000000ba006'::uuid, 'b2000000-0000-4000-8000-0000000ba004'::uuid]), 2, 'grilla: confirma las marcadas');
select is((select count(*)::int from public.observation_validations where observation_id in ('b2000000-0000-4000-8000-0000000ba006', 'b2000000-0000-4000-8000-0000000ba004') and method = 'grilla' and decision = 'confirmado'), 2, 'grilla: una validación individual por detección, con método grilla');
select is((select count(*)::int from public.observation_validations where observation_id = 'b2000000-0000-4000-8000-0000000ba008'), 0, 'grilla: las desmarcadas quedan pendientes');
select throws_ok($$select public.confirm_observations_grid(array['b2000000-0000-4000-8000-0000001' || '00000'::text]::uuid[])$$, 'P0001', null, 'grilla: no confirma detecciones de otra organización');

-- ------------------------------------------------------------ zonas
select throws_ok(
  $$select public.validate_zone('b2000000-0000-4000-8000-00000009a001'::uuid, 'bache', array['b2000000-0000-4000-8000-0000000ba003'::uuid], array['b2000000-0000-4000-8000-0000000ba003'::uuid], 'confirmado')$$,
  'P0001', null, 'zona: exige al menos 2 detecciones');
select throws_ok(
  $$select public.validate_zone('b2000000-0000-4000-8000-00000009a001'::uuid, 'bache', array['b2000000-0000-4000-8000-0000000ba001','b2000000-0000-4000-8000-0000000ba005']::uuid[], array['b2000000-0000-4000-8000-0000000ba001']::uuid[], 'confirmado')$$,
  'P0001', null, 'zona: todas de la misma clase');
select throws_ok(
  $$select public.validate_zone('b2000000-0000-4000-8000-00000009a001'::uuid, 'bache', array['b2000000-0000-4000-8000-0000000ba001','b2000000-0000-4000-8000-0000000ba002','b2000000-0000-4000-8000-0000000ba003']::uuid[], array['b2000000-0000-4000-8000-0000000ba001']::uuid[], 'confirmado', null, null, 10)$$,
  'P0001', null, 'zona: rechaza huecos mayores al máximo (12 m > 10 m)');
select throws_ok(
  $$select public.validate_zone('b2000000-0000-4000-8000-00000009a001'::uuid, 'bache', array['b2000000-0000-4000-8000-0000000ba001','b2000000-0000-4000-8000-0000000ba002']::uuid[], array['b2000000-0000-4000-8000-0000000ba003']::uuid[], 'confirmado')$$,
  'P0001', null, 'zona: las fotos representativas son de la zona');

select is(
  (select array[km_start, km_end]::numeric[] from public.validate_zone('b2000000-0000-4000-8000-00000009a001'::uuid, 'bache',
     array['b2000000-0000-4000-8000-0000000ba001','b2000000-0000-4000-8000-0000000ba002','b2000000-0000-4000-8000-0000000ba003']::uuid[],
     array['b2000000-0000-4000-8000-0000000ba001','b2000000-0000-4000-8000-0000000ba002','b2000000-0000-4000-8000-0000000ba003']::uuid[],
     'confirmado', null, 'media')),
  array[1.000, 1.022]::numeric[], 'zona: guarda km de inicio y fin');
select is((select count(*)::int from public.observation_validations where method = 'zona' and zone_id is not null and decision = 'confirmado' and validated_severity = 'media'
           and observation_id in ('b2000000-0000-4000-8000-0000000ba001','b2000000-0000-4000-8000-0000000ba002','b2000000-0000-4000-8000-0000000ba003')), 3,
          'zona: la decisión se aplica a cada detección, con método zona');
select is((select count(*)::int from public.observation_zones), 1, 'zona: queda registrada');
select throws_ok($$update public.observation_zones set km_end = 9$$, null, null, 'zona: no se edita');

-- ------------------------------------------------------------ cerrar revisión
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000002', true);
select throws_ok($$select public.close_run_review('b2000000-0000-4000-8000-00000009a001'::uuid)$$, 'P0001', null, 'operador: no cierra la revisión');
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000001', true);
select is(public.close_run_review('b2000000-0000-4000-8000-00000009a001'::uuid), 2, 'cerrar: pasa las 2 pendientes a No revisado');
select is((select validation_status from public.observations_with_status where id = 'b2000000-0000-4000-8000-0000000ba008'), 'no_revisado', 'cerrar: estado No revisado (distinto de rechazado)');
select is((select validation_method from public.observations_with_status where id = 'b2000000-0000-4000-8000-0000000ba008'), 'cierre', 'cerrar: método cierre');
select is((select validated_by from public.observation_validations where observation_id = 'b2000000-0000-4000-8000-0000000ba008'), 'b2000000-0000-4000-8000-000000000001'::uuid, 'cerrar: registra quién cerró');
select is((select status from public.processing_runs where id = 'b2000000-0000-4000-8000-00000009a001'), 'finalizado', 'cerrar: la corrida pasa a Finalizado');
select ok(exists (select 1 from public.processing_events where run_id = 'b2000000-0000-4000-8000-00000009a001' and to_status = 'finalizado' and message ilike '%no revisado%'), 'cerrar: queda el evento en el historial');
select throws_ok($$select public.close_run_review('b2000000-0000-4000-8000-00000009a001'::uuid)$$, 'P0001', null, 'cerrar: solo en revisión pendiente');
select is((select count(*)::int from public.observations_with_status where run_id = 'b2000000-0000-4000-8000-00000009a001' and validation_status = 'detectado_por_ia'), 0, 'cerrar: no queda nada pendiente');

-- «No revisado» no cuenta como deterioro activo en la línea de tiempo
select is(
  (select sum((seg->>'active_observations')::int)::int from jsonb_array_elements(public.get_route_timeline_data('b2000000-0000-4000-8000-00000000a0a1'::uuid, 'ascendente', 100)->'pavement_segments') seg),
  6, 'línea de tiempo: «No revisado» no es deterioro activo');
select is(
  (select sum((seg->'by_validation'->>'no_revisado')::int)::int from jsonb_array_elements(public.get_route_timeline_data('b2000000-0000-4000-8000-00000000a0a1'::uuid, 'ascendente', 100)->'pavement_segments') seg),
  2, 'línea de tiempo: cuenta los No revisado aparte');

-- Informe: método y tramo de cada validación; «No revisado» queda afuera.
select is(
  (select count(*)::int from jsonb_array_elements(public.get_report_evidence_bundle('b2000000-0000-4000-8000-0000000ea001'::uuid)->'validated_observations')),
  6, 'informe: incluye las 6 validadas y deja afuera las No revisado');
select is(
  (select string_agg(distinct e->>'validation_method', ',' order by e->>'validation_method') from jsonb_array_elements(public.get_report_evidence_bundle('b2000000-0000-4000-8000-0000000ea001'::uuid)->'validated_observations') e),
  'grilla,individual,zona', 'informe: trae el método de cada validación');
select is(
  (select array[(e->>'zone_km_start')::numeric, (e->>'zone_km_end')::numeric] from jsonb_array_elements(public.get_report_evidence_bundle('b2000000-0000-4000-8000-0000000ea001'::uuid)->'validated_observations') e where e->>'id' = 'b2000000-0000-4000-8000-0000000ba002'),
  array[1.000, 1.022]::numeric[], 'informe: la zona viene con su tramo');

-- ------------------------------------------------------------ umbrales
-- Org A tiene 6 validaciones reales (< 30): valores por defecto.
select is((public.get_confidence_tiers('b2000000-0000-4000-8000-0000000000a1'::uuid)->>'high')::numeric, 0.5, 'umbrales: Alta por defecto 0,5 con menos de 30 validaciones');
select is((public.get_confidence_tiers('b2000000-0000-4000-8000-0000000000a1'::uuid)->>'low')::numeric, 0.35, 'umbrales: Baja por defecto 0,35');
select is(public.get_confidence_tiers('b2000000-0000-4000-8000-0000000000a1'::uuid)->>'high_source', 'por_defecto', 'umbrales: indica que es el valor por defecto');
select throws_ok($$select public.get_confidence_tiers('b2000000-0000-4000-8000-0000000000b1'::uuid)$$, 'P0001', null, 'umbrales: no se consultan de otra organización');

select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000003', true);
-- Org B. Alta: menor t con ≥ 90 % confirmadas entre las de confianza ≥ t (n ≥ 30):
--   ≥ 0,64 → 30 + 3 (0,64 0,66 0,68) = 33 de 36 = 91,7 %; ≥ 0,63 → 33 de 37 = 89,2 %.
select is((public.get_confidence_tiers('b2000000-0000-4000-8000-0000000000b1'::uuid)->>'high')::numeric, 0.64, 'umbrales: Alta calculada = 0,64');
-- Baja: menor t con ≥ 50 % confirmadas entre las de confianza ≥ t:
--   ≥ 0,278 (quedan 34 bajas) → 35 + 2 = 37 de 74 = 50 %; ≥ 0,275 → 37 de 75 = 49,3 %.
select is((public.get_confidence_tiers('b2000000-0000-4000-8000-0000000000b1'::uuid)->>'low')::numeric, 0.278, 'umbrales: corte Media/Baja calculado = 0,278');
select is((public.get_confidence_tiers('b2000000-0000-4000-8000-0000000000b1'::uuid)->>'validations_count')::int, 80, 'umbrales: informa cuántas validaciones usó');

select * from finish();
rollback;
