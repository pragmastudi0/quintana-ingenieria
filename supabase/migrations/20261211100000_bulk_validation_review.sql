-- Validación amigable para muchos deterioros (pedido del 2026-12-10).
-- Cada validación sigue siendo una fila individual y trazable; se agrega el método
-- (individual, grilla, zona, cierre), las zonas validadas en bloque, el cierre de
-- revisión con «No revisado» y los umbrales de bandeja calculados por organización.

-- ------------------------------------------------------------------ zonas
create table public.observation_zones (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  run_id uuid not null references public.processing_runs(id) on delete cascade,
  class_code text not null references public.indicator_classes(code),
  km_start numeric(8,3) not null,
  km_end numeric(8,3) not null,
  max_gap_m numeric(6,1) not null check (max_gap_m > 0),
  observation_ids uuid[] not null check (cardinality(observation_ids) >= 2),
  representative_ids uuid[] not null default '{}',
  decision text not null check (decision in ('confirmado', 'corregido', 'rechazado')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index idx_observation_zones_run on public.observation_zones (run_id);

alter table public.observation_zones enable row level security;
create policy observation_zones_select_org on public.observation_zones
  for select to authenticated using (org_id in (select public.user_org_ids()));
revoke insert, update, delete, truncate on public.observation_zones from anon, authenticated;
grant select on public.observation_zones to authenticated;
create trigger trg_observation_zones_immutable before update or delete on public.observation_zones
  for each row execute function public.prevent_append_only_mutation();
create trigger trg_observation_zones_no_truncate before truncate on public.observation_zones
  for each statement execute function public.prevent_evidence_truncate();

-- ------------------------------------------------------------------ método y «No revisado»
alter table public.observation_validations
  add column method text not null default 'individual',
  add column zone_id uuid references public.observation_zones(id) on delete restrict;

alter table public.observation_validations
  drop constraint observation_validations_decision_check,
  add constraint observation_validations_decision_check
    check (decision in ('confirmado', 'corregido', 'rechazado', 'no_revisado')),
  add constraint observation_validations_method_check
    check (method in ('individual', 'grilla', 'zona', 'cierre')),
  add constraint observation_validations_cierre_check
    check ((decision = 'no_revisado') = (method = 'cierre')),
  add constraint observation_validations_zona_check
    check ((method = 'zona') = (zone_id is not null));

create index idx_observation_validations_zone on public.observation_validations (zone_id) where zone_id is not null;

-- Las vistas suman el método y la zona al final (mismas columnas previas, mismo orden).
create or replace view public.observations_with_status
with (security_invoker = true) as
 SELECT o.id, o.org_id, o.survey_id, o.video_id, o.run_id, o.frame_id, o.detection_index,
    o.indicator_group, o.class_code, o.proposed_severity, o.confidence, o.bbox, o.metrics, o.geom,
    o.chainage_km, o.chainage_is_estimated, o.position_confidence, o.observed_at, o.model_name,
    o.model_version, o.created_at, r.is_simulated, r.license_status,
    COALESCE(v.decision, 'detectado_por_ia'::text) AS validation_status,
    COALESCE(v.validated_class_code, o.class_code) AS effective_class_code,
    COALESCE(v.validated_severity, o.proposed_severity) AS effective_severity,
    v.technical_note, v.validated_by, v.validated_at,
    v.method AS validation_method,
    v.zone_id
   FROM observations o
     JOIN processing_runs r ON r.id = o.run_id
     LEFT JOIN LATERAL ( SELECT ov.decision, ov.validated_class_code, ov.validated_severity,
            ov.technical_note, ov.validated_by, ov.validated_at, ov.method, ov.zone_id
           FROM observation_validations ov
          WHERE ov.observation_id = o.id
          ORDER BY ov.validated_at DESC
         LIMIT 1) v ON true;

create or replace view public.observations_map_view
with (security_invoker = true) as
 SELECT ows.id, ows.org_id, ows.survey_id, ows.video_id, ows.run_id, ows.frame_id, ows.detection_index,
    ows.indicator_group, ows.class_code, ic.label_es AS class_label, ows.proposed_severity,
    ows.confidence, ows.bbox, ows.metrics,
    COALESCE(fcv.chainage_km, ows.chainage_km) AS chainage_km,
    ows.chainage_is_estimated,
    COALESCE(fcv.position_confidence, ows.position_confidence) AS position_confidence,
    ows.observed_at, ows.model_name, ows.model_version, ows.created_at, ows.is_simulated,
    ows.license_status, ows.validation_status, ows.effective_class_code,
    ic_eff.label_es AS effective_class_label, ows.effective_severity, ows.technical_note,
    ows.validated_by, ows.validated_at, vf.storage_path AS frame_storage_path,
    vf.width AS frame_width, vf.height AS frame_height, vf.timestamp_ms, vf.survey_timestamp_ms,
    st_y(ows.geom) AS lat, st_x(ows.geom) AS lon,
    ows.validation_method,
    ows.zone_id
   FROM observations_with_status ows
     JOIN indicator_classes ic ON ic.code = ows.class_code
     JOIN indicator_classes ic_eff ON ic_eff.code = ows.effective_class_code
     JOIN video_frames vf ON vf.id = ows.frame_id
     LEFT JOIN survey_chainage_calibrations scc ON scc.survey_id = ows.survey_id AND scc.is_active = true
     LEFT JOIN frame_chainage_versions fcv ON fcv.calibration_id = scc.id AND fcv.frame_id = ows.frame_id;

-- ------------------------------------------------------------------ validate_observation
drop function public.validate_observation(uuid, text, text, text, text);

create function public.validate_observation(
  p_observation_id uuid,
  p_decision text,
  p_validated_class_code text default null,
  p_validated_severity text default null,
  p_technical_note text default null,
  p_method text default 'individual',
  p_zone_id uuid default null
)
returns public.observation_validations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid;
  v_obs public.observations%rowtype;
  v_run public.processing_runs%rowtype;
  v_validation public.observation_validations%rowtype;
  v_unvalidated_count integer;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Debés iniciar sesión para validar observaciones';
  end if;

  select * into v_obs
  from public.observations
  where id = p_observation_id
    and public.user_has_role(org_id, array['admin','validator']);

  if not found then
    raise exception 'Observación no encontrada o sin permisos';
  end if;

  if p_decision not in ('confirmado', 'corregido', 'rechazado') then
    raise exception 'Decisión de validación inválida: %', p_decision;
  end if;

  if coalesce(p_method, '') not in ('individual', 'grilla', 'zona') then
    raise exception 'Método de validación inválido: %', p_method;
  end if;

  if p_method = 'grilla' and p_decision <> 'confirmado' then
    raise exception 'En la grilla solo se confirman detecciones';
  end if;

  if p_method = 'zona' then
    if p_zone_id is null or not exists (
      select 1 from public.observation_zones z
      where z.id = p_zone_id and z.run_id = v_obs.run_id and p_observation_id = any (z.observation_ids)
    ) then
      raise exception 'La detección no pertenece a la zona indicada';
    end if;
  elsif p_zone_id is not null then
    raise exception 'Solo el método zona lleva zona';
  end if;

  if p_decision = 'corregido' and (p_validated_class_code is null or btrim(p_validated_class_code) = '') then
    raise exception 'Debés indicar la clase corregida al marcar una observación como Corregido';
  end if;

  insert into public.observation_validations (
    org_id, observation_id, decision, validated_class_code, validated_severity,
    technical_note, validated_by, validated_at, method, zone_id
  )
  values (
    v_obs.org_id,
    v_obs.id,
    p_decision,
    nullif(btrim(coalesce(p_validated_class_code, '')), ''),
    nullif(btrim(coalesce(p_validated_severity, '')), ''),
    nullif(btrim(coalesce(p_technical_note, '')), ''),
    v_uid,
    clock_timestamp(),
    p_method,
    p_zone_id
  )
  returning * into v_validation;

  select * into v_run
  from public.processing_runs
  where id = v_obs.run_id
  for update;

  select count(*)::integer into v_unvalidated_count
  from public.observations o
  where o.run_id = v_obs.run_id
    and not exists (
      select 1 from public.observation_validations ov where ov.observation_id = o.id
    );

  if v_unvalidated_count = 0 and v_run.status = 'revision_pendiente' then
    update public.processing_runs
    set status = 'finalizado', completed_at = now()
    where id = v_run.id;

    insert into public.processing_events (org_id, run_id, from_status, to_status, message, metadata, actor_id)
    values (
      v_run.org_id, v_run.id, 'revision_pendiente', 'finalizado',
      'Todas las observaciones de la corrida fueron validadas',
      jsonb_build_object('last_observation_id', v_obs.id, 'decision', p_decision, 'method', p_method),
      v_uid
    );
  end if;

  return v_validation;
end;
$$;

revoke all on function public.validate_observation(uuid, text, text, text, text, text, uuid) from public, anon;
grant execute on function public.validate_observation(uuid, text, text, text, text, text, uuid) to authenticated, service_role;

-- ------------------------------------------------------------------ grilla
create function public.confirm_observations_grid(
  p_observation_ids uuid[],
  p_validated_severity text default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_count integer := 0;
begin
  if p_observation_ids is null or cardinality(p_observation_ids) = 0 then
    raise exception 'No hay detecciones marcadas para confirmar';
  end if;
  if cardinality(p_observation_ids) > 500 then
    raise exception 'Se pueden confirmar hasta 500 detecciones por vez';
  end if;
  foreach v_id in array (select array_agg(distinct x) from unnest(p_observation_ids) x) loop
    perform public.validate_observation(v_id, 'confirmado', null, p_validated_severity, null, 'grilla', null);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke all on function public.confirm_observations_grid(uuid[], text) from public, anon;
grant execute on function public.confirm_observations_grid(uuid[], text) to authenticated, service_role;

-- ------------------------------------------------------------------ zona
create function public.validate_zone(
  p_run_id uuid,
  p_class_code text,
  p_observation_ids uuid[],
  p_representative_ids uuid[],
  p_decision text,
  p_validated_class_code text default null,
  p_validated_severity text default null,
  p_max_gap_m numeric default 15
)
returns public.observation_zones
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.processing_runs%rowtype;
  v_ids uuid[];
  v_n integer;
  v_found integer;
  v_wrong_class integer;
  v_null_km integer;
  v_max_gap_km numeric;
  v_zone public.observation_zones%rowtype;
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Debés iniciar sesión para validar observaciones';
  end if;

  select * into v_run from public.processing_runs
  where id = p_run_id and public.user_has_role(org_id, array['admin','validator']);
  if not found then
    raise exception 'Corrida no encontrada o sin permisos';
  end if;

  if p_decision not in ('confirmado', 'corregido', 'rechazado') then
    raise exception 'Decisión de validación inválida: %', p_decision;
  end if;
  if p_max_gap_m is null or p_max_gap_m <= 0 then
    raise exception 'La distancia máxima entre detecciones debe ser mayor a 0';
  end if;

  select array_agg(distinct x) into v_ids from unnest(coalesce(p_observation_ids, '{}')) x;
  v_n := coalesce(cardinality(v_ids), 0);
  if v_n < 2 then
    raise exception 'Una zona necesita al menos 2 detecciones';
  end if;

  select count(*), count(*) filter (where m.effective_class_code <> p_class_code), count(*) filter (where m.chainage_km is null)
  into v_found, v_wrong_class, v_null_km
  from public.observations_map_view m
  where m.id = any (v_ids) and m.run_id = p_run_id;

  if v_found <> v_n then
    raise exception 'Hay detecciones que no son de esta corrida';
  end if;
  if v_wrong_class > 0 then
    raise exception 'Todas las detecciones de una zona deben ser de la misma clase';
  end if;
  if v_null_km > 0 then
    raise exception 'Hay detecciones sin progresiva: no se pueden agrupar en zona';
  end if;

  select coalesce(max(gap), 0) into v_max_gap_km
  from (
    select m.chainage_km - lag(m.chainage_km) over (order by m.chainage_km) as gap
    from public.observations_map_view m
    where m.id = any (v_ids)
  ) g;
  if v_max_gap_km * 1000 > p_max_gap_m then
    raise exception 'Hay % m entre dos detecciones consecutivas: la zona admite hasta % m', round(v_max_gap_km * 1000, 1), p_max_gap_m;
  end if;

  if p_representative_ids is null or cardinality(p_representative_ids) = 0
     or exists (select 1 from unnest(p_representative_ids) r where not (r = any (v_ids))) then
    raise exception 'Las fotos representativas deben ser de la zona';
  end if;

  insert into public.observation_zones (
    org_id, survey_id, run_id, class_code, km_start, km_end, max_gap_m,
    observation_ids, representative_ids, decision, created_by
  )
  select v_run.org_id, v_run.survey_id, v_run.id, p_class_code,
         min(m.chainage_km), max(m.chainage_km), p_max_gap_m,
         v_ids, p_representative_ids, p_decision, auth.uid()
  from public.observations_map_view m
  where m.id = any (v_ids)
  returning * into v_zone;

  foreach v_id in array v_ids loop
    perform public.validate_observation(
      v_id, p_decision,
      case when p_decision = 'corregido' then p_validated_class_code else null end,
      case when p_decision = 'rechazado' then null else p_validated_severity end,
      null, 'zona', v_zone.id
    );
  end loop;

  return v_zone;
end;
$$;

revoke all on function public.validate_zone(uuid, text, uuid[], uuid[], text, text, text, numeric) from public, anon;
grant execute on function public.validate_zone(uuid, text, uuid[], uuid[], text, text, text, numeric) to authenticated, service_role;

-- ------------------------------------------------------------------ cerrar revisión
create function public.close_run_review(p_run_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_run public.processing_runs%rowtype;
  v_count integer;
begin
  if v_uid is null then
    raise exception 'Debés iniciar sesión para cerrar la revisión';
  end if;

  select * into v_run from public.processing_runs
  where id = p_run_id and public.user_has_role(org_id, array['admin','validator'])
  for update;
  if not found then
    raise exception 'Corrida no encontrada o sin permisos';
  end if;
  if v_run.status <> 'revision_pendiente' then
    raise exception 'Solo se puede cerrar una revisión pendiente';
  end if;

  insert into public.observation_validations (org_id, observation_id, decision, validated_by, validated_at, method, technical_note)
  select o.org_id, o.id, 'no_revisado', v_uid, clock_timestamp(), 'cierre', 'Sin revisar al cerrar la revisión'
  from public.observations o
  where o.run_id = v_run.id
    and not exists (select 1 from public.observation_validations ov where ov.observation_id = o.id);
  get diagnostics v_count = row_count;

  update public.processing_runs set status = 'finalizado', completed_at = now() where id = v_run.id;

  insert into public.processing_events (org_id, run_id, from_status, to_status, message, metadata, actor_id)
  values (
    v_run.org_id, v_run.id, 'revision_pendiente', 'finalizado',
    format('Revisión cerrada: %s detección(es) sin revisar pasaron a «No revisado»', v_count),
    jsonb_build_object('no_revisado', v_count),
    v_uid
  );

  return v_count;
end;
$$;

revoke all on function public.close_run_review(uuid) from public, anon;
grant execute on function public.close_run_review(uuid) to authenticated, service_role;

-- ------------------------------------------------------------------ umbrales de bandeja
-- Alta = menor confianza t tal que, entre las detecciones validadas con confianza ≥ t,
-- al menos el 90 % fue confirmada (n ≥ 30). Media/Baja: igual, con el 50 %.
-- Sin datos suficientes: 0,5 y 0,35. Solo corridas reales; «No revisado» no cuenta.
create function public.get_confidence_tiers(p_org_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c_min_n constant integer := 30;
  v_total integer;
  v_high numeric;
  v_high_n integer;
  v_high_rate numeric;
  v_low numeric;
  v_low_n integer;
  v_low_rate numeric;
begin
  if auth.role() <> 'service_role' and not (p_org_id in (select public.user_org_ids())) then
    raise exception 'Organización no encontrada o sin permisos';
  end if;

  with lastv as (
    select distinct on (ov.observation_id) ov.decision, o.confidence
    from public.observation_validations ov
    join public.observations o on o.id = ov.observation_id
    join public.processing_runs r on r.id = o.run_id
    where ov.org_id = p_org_id and not coalesce(r.is_simulated, false)
    order by ov.observation_id, ov.validated_at desc
  ),
  v as (
    select confidence, (decision = 'confirmado') as ok from lastv where decision <> 'no_revisado'
  ),
  cand as (
    select c.t,
           (select count(*) from v where v.confidence >= c.t)::integer as n,
           (select avg(v.ok::int) from v where v.confidence >= c.t) as rate
    from (select distinct confidence as t from v) c
  )
  select
    (select count(*)::integer from v),
    (select t from cand where n >= c_min_n and rate >= 0.9 order by t limit 1),
    (select n from cand where n >= c_min_n and rate >= 0.9 order by t limit 1),
    (select rate from cand where n >= c_min_n and rate >= 0.9 order by t limit 1),
    (select t from cand where n >= c_min_n and rate >= 0.5 order by t limit 1),
    (select n from cand where n >= c_min_n and rate >= 0.5 order by t limit 1),
    (select rate from cand where n >= c_min_n and rate >= 0.5 order by t limit 1)
  into v_total, v_high, v_high_n, v_high_rate, v_low, v_low_n, v_low_rate;

  return jsonb_build_object(
    'high', coalesce(v_high, 0.5),
    'high_source', case when v_high is null then 'por_defecto' else 'calculado' end,
    'high_n', v_high_n,
    'high_rate', round(v_high_rate, 4),
    'low', least(coalesce(v_low, 0.35), coalesce(v_high, 0.5)),
    'low_source', case when v_low is null then 'por_defecto' else 'calculado' end,
    'low_n', v_low_n,
    'low_rate', round(v_low_rate, 4),
    'validations_count', v_total,
    'min_validations', c_min_n,
    'target_high', 0.9,
    'target_low', 0.5
  );
end;
$$;

revoke all on function public.get_confidence_tiers(uuid) from public, anon;
grant execute on function public.get_confidence_tiers(uuid) to authenticated, service_role;

-- ------------------------------------------------------------------ línea de tiempo
-- «No revisado» no es un deterioro activo y se cuenta aparte.
CREATE OR REPLACE FUNCTION public.get_route_timeline_data(p_route_id uuid, p_direction text, p_segment_length_m integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_step_km numeric;
  v_route jsonb;
  v_surveys jsonb;
  v_pavement jsonb;
  v_paint jsonb;
begin
  if p_segment_length_m is null or p_segment_length_m <= 0 then
    raise exception 'p_segment_length_m debe ser mayor a 0';
  end if;
  if p_direction not in ('ascendente', 'descendente') then
    raise exception 'Sentido inválido: %', p_direction;
  end if;

  v_step_km := (p_segment_length_m::numeric / 1000.0);

  select jsonb_build_object(
    'id', r.id,
    'code', r.code,
    'name', r.name
  )
  into v_route
  from public.routes r
  where r.id = p_route_id;

  if v_route is null then
    return null;
  end if;

  with target_surveys as (
    select
      s.id,
      s.survey_date,
      s.camera_model,
      s.km_from,
      s.km_to,
      s.direction,
      s.created_at,
      r_latest.id as latest_run_id,
      coalesce(r_latest.is_simulated, false) as is_simulated,
      r_latest.status as run_status,
      r_latest.model_name,
      r_latest.model_version
    from public.surveys s
    left join lateral (
      select pr.id, pr.is_simulated, pr.status, pr.model_name, pr.model_version
      from public.processing_runs pr
      where pr.survey_id = s.id
        and pr.status <> 'cancelado'
      order by pr.created_at desc
      limit 1
    ) r_latest on true
    where s.route_id = p_route_id
      and s.direction = p_direction
    order by s.survey_date asc, s.created_at asc
  ),
  obs_binned as (
    select
      ts.id as survey_id,
      ts.survey_date,
      round((floor((ows.chainage_km + 0.000000001) / v_step_km) * v_step_km)::numeric, 3) as segment_km_start,
      ows.effective_class_code,
      ows.validation_status,
      ows.is_simulated
    from target_surveys ts
    join public.observations_with_status ows on ows.survey_id = ts.id
    join public.observations obs on obs.id = ows.id
    where (ts.latest_run_id is null or ows.run_id = ts.latest_run_id)
      and ows.chainage_km is not null
      and coalesce(obs.is_off_route, false) = false
  ),
  obs_agg as (
    select
      survey_id,
      segment_km_start,
      round((segment_km_start + v_step_km)::numeric, 3) as segment_km_end,
      count(*)::integer as total_observations,
      count(*) filter (where validation_status not in ('rechazado', 'no_revisado'))::integer as active_observations,
      count(*) filter (where validation_status in ('confirmado', 'corregido', 'rechazado'))::integer as validated_observations,
      bool_or(is_simulated) as has_simulated,
      jsonb_build_object(
        'fisura_longitudinal', count(*) filter (where effective_class_code = 'fisura_longitudinal' and validation_status not in ('rechazado', 'no_revisado')),
        'fisura_transversal', count(*) filter (where effective_class_code = 'fisura_transversal' and validation_status not in ('rechazado', 'no_revisado')),
        'piel_de_cocodrilo', count(*) filter (where effective_class_code = 'piel_de_cocodrilo' and validation_status not in ('rechazado', 'no_revisado')),
        'bache', count(*) filter (where effective_class_code = 'bache' and validation_status not in ('rechazado', 'no_revisado')),
        'parche', count(*) filter (where effective_class_code = 'parche' and validation_status not in ('rechazado', 'no_revisado'))
      ) as by_class,
      jsonb_build_object(
        'detectado_por_ia', count(*) filter (where validation_status = 'detectado_por_ia'),
        'confirmado', count(*) filter (where validation_status = 'confirmado'),
        'corregido', count(*) filter (where validation_status = 'corregido'),
        'rechazado', count(*) filter (where validation_status = 'rechazado'),
        'no_revisado', count(*) filter (where validation_status = 'no_revisado')
      ) as by_validation
    from obs_binned
    group by survey_id, segment_km_start
  ),
  paint_rows as (
    select
      psa.survey_id,
      psa.run_id,
      psa.segment_km_start,
      psa.segment_km_end,
      psa.segment_length_m,
      psa.marking_type,
      psa.avg_visible_continuity_pct,
      psa.frames_count,
      psa.is_simulated,
      psa.model_name,
      psa.model_version
    from public.paint_segment_aggregates psa
    join target_surveys ts on ts.id = psa.survey_id
    where (ts.latest_run_id is null or psa.run_id = ts.latest_run_id)
      and psa.route_id = p_route_id
      and psa.direction = p_direction
  )
  select
    coalesce((select jsonb_agg(to_jsonb(ts) order by ts.survey_date asc, ts.created_at asc) from target_surveys ts), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(oa) order by oa.segment_km_start asc) from obs_agg oa), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(pr) order by pr.segment_km_start asc, pr.marking_type asc) from paint_rows pr), '[]'::jsonb)
  into v_surveys, v_pavement, v_paint;

  return jsonb_build_object(
    'route', v_route,
    'direction', p_direction,
    'segment_length_m', p_segment_length_m,
    'surveys', v_surveys,
    'pavement_segments', v_pavement,
    'paint_segments', v_paint
  );
end;
$function$;

-- ------------------------------------------------------------------ informe
-- Cada validación lleva su método y, si fue en bloque, el tramo de la zona.
CREATE OR REPLACE FUNCTION public.get_report_evidence_bundle(p_report_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
declare
  v_report public.reports%rowtype;
  v_route public.routes%rowtype;
  v_work jsonb := null;
  v_surveys jsonb := '[]'::jsonb;
  v_validated_obs jsonb := '[]'::jsonb;
  v_videos jsonb := '[]'::jsonb;
  v_frames jsonb := '[]'::jsonb;
  v_paint_segments jsonb := '[]'::jsonb;
  v_has_sim boolean := false;
  v_has_internal_review boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Debés iniciar sesión para consultar el informe';
  end if;

  select r.* into v_report
  from public.reports r
  where r.id = p_report_id
    and (
      r.org_id in (select public.user_org_ids())
      or exists (
        select 1 from public.report_shares rs
        where rs.report_id = r.id and rs.user_id = auth.uid()
      )
    );

  if not found then
    raise exception 'Informe no encontrado o sin permisos';
  end if;

  select * into v_route
  from public.routes
  where id = v_report.route_id;

  if v_report.marking_work_id is not null then
    select to_jsonb(w) into v_work
    from public.marking_works w
    where w.id = v_report.marking_work_id;
  end if;

  with matched_surveys as (
    select
      s.id,
      s.survey_date,
      s.camera_model,
      s.gps_source,
      s.km_from,
      s.km_to,
      pr.id as latest_run_id,
      pr.model_name,
      pr.model_version,
      coalesce(pr.is_simulated, false) as is_simulated,
      coalesce(pr.license_status, 'verified') as license_status,
      pr.quality_summary
    from public.surveys s
    left join lateral (
      select p.id, p.model_name, p.model_version, p.is_simulated, p.license_status, p.quality_summary
      from public.processing_runs p
      where p.survey_id = s.id and p.status <> 'cancelado'
      order by p.created_at desc
      limit 1
    ) pr on true
    where s.org_id = v_report.org_id
      and s.route_id = v_report.route_id
      and s.direction = v_report.direction
      and s.survey_date between v_report.date_from and v_report.date_to
    order by s.survey_date asc, s.created_at asc
  ),
  obs_val as (
    select
      ows.id,
      ows.survey_id,
      ms.survey_date,
      ows.frame_id,
      ows.video_id,
      ows.class_code,
      ows.effective_class_code,
      ic.label_es as effective_class_label,
      ows.effective_severity,
      ows.validation_status,
      ows.technical_note,
      ows.chainage_km,
      ows.chainage_is_estimated,
      ows.position_confidence,
      ows.model_name,
      ows.model_version,
      ows.is_simulated,
      coalesce(pr_obs.license_status, 'verified') as license_status,
      ows.validated_at,
      coalesce(u.raw_user_meta_data->>'full_name', u.email::text, 'Validador') as validator_name,
      vf.storage_path as frame_storage_path,
      vf.sha256 as frame_sha256,
      vf.is_uploaded_evidence,
      coalesce(ows.validation_method, 'individual') as validation_method,
      ows.zone_id,
      oz.km_start as zone_km_start,
      oz.km_end as zone_km_end
    from matched_surveys ms
    join public.observations_with_status ows on ows.survey_id = ms.id
    left join public.observation_zones oz on oz.id = ows.zone_id
    join public.indicator_classes ic on ic.code = ows.effective_class_code
    join public.video_frames vf on vf.id = ows.frame_id
    left join public.processing_runs pr_obs on pr_obs.id = ows.run_id
    left join auth.users u on u.id = ows.validated_by
    where (ms.latest_run_id is null or ows.run_id = ms.latest_run_id)
      and ows.validation_status in ('confirmado', 'corregido', 'rechazado')
    order by ms.survey_date asc, ows.chainage_km asc nulls last
  ),
  vids as (
    select distinct on (sv.id)
      sv.id,
      sv.survey_id,
      ms.survey_date,
      sv.chapter_index,
      sv.original_filename,
      sv.sha256,
      sv.duration_seconds,
      sv.width,
      sv.height
    from matched_surveys ms
    join public.survey_videos sv on sv.survey_id = ms.id
    order by sv.id
  ),
  cited_frames as (
    select distinct on (ov.frame_id)
      ov.frame_id,
      ov.survey_id,
      ov.survey_date,
      ov.chainage_km,
      ov.position_confidence,
      ov.frame_storage_path as storage_path,
      ov.frame_sha256 as sha256,
      ov.is_uploaded_evidence
    from obs_val ov
    order by ov.frame_id
  ),
  paints as (
    select
      psa.survey_id,
      ms.survey_date,
      psa.segment_km_start,
      psa.segment_km_end,
      psa.marking_type,
      psa.avg_visible_continuity_pct,
      psa.frames_count,
      psa.is_simulated,
      psa.model_name,
      psa.model_version
    from matched_surveys ms
    join public.paint_segment_aggregates psa on psa.survey_id = ms.id
    where (ms.latest_run_id is null or psa.run_id = ms.latest_run_id)
    order by psa.segment_km_start asc, ms.survey_date asc, psa.marking_type asc
  )
  select
    coalesce((select jsonb_agg(to_jsonb(ms)) from matched_surveys ms), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(ov)) from obs_val ov), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(vd)) from vids vd), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(cf)) from cited_frames cf), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(pt)) from paints pt), '[]'::jsonb),
    (
      v_report.contains_simulated
      or exists (select 1 from matched_surveys where is_simulated = true)
      or exists (select 1 from obs_val where is_simulated = true)
      or exists (select 1 from paints where is_simulated = true)
    ),
    (
      exists (select 1 from matched_surveys where license_status = 'internal_review')
      or exists (select 1 from obs_val where license_status = 'internal_review')
      or exists (
        select 1
        from matched_surveys ms
        join public.frame_paint_metrics fpm on fpm.run_id = ms.latest_run_id
        where fpm.license_status = 'internal_review'
      )
    )
  into
    v_surveys,
    v_validated_obs,
    v_videos,
    v_frames,
    v_paint_segments,
    v_has_sim,
    v_has_internal_review;

  return jsonb_build_object(
    'report', to_jsonb(v_report),
    'route', jsonb_build_object('id', v_route.id, 'code', v_route.code, 'name', v_route.name),
    'marking_work', v_work,
    'surveys', v_surveys,
    'validated_observations', v_validated_obs,
    'original_videos', v_videos,
    'evidence_frames', v_frames,
    'paint_segments', v_paint_segments,
    'contains_simulated', coalesce(v_has_sim, false),
    'contains_internal_review', coalesce(v_has_internal_review, false)
  );
end;
$function$;
