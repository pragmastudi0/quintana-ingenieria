-- Hito 1.5: Vista de resultados georreferenciados, GeoJSON de traza y validación inmutable
-- con transición automática a 'finalizado' cuando todas las observaciones fueron validadas.

-- ---------------------------------------------------------------------------
-- 1. Vista enriquecida para mapa, galería y exportación (respetando RLS)
-- ---------------------------------------------------------------------------

create or replace view public.observations_map_view
with (security_invoker = true) as
select
  ows.id,
  ows.org_id,
  ows.survey_id,
  ows.video_id,
  ows.run_id,
  ows.frame_id,
  ows.detection_index,
  ows.indicator_group,
  ows.class_code,
  ic.label_es as class_label,
  ows.proposed_severity,
  ows.confidence,
  ows.bbox,
  ows.metrics,
  ows.chainage_km,
  ows.chainage_is_estimated,
  ows.position_confidence,
  ows.observed_at,
  ows.model_name,
  ows.model_version,
  ows.created_at,
  ows.is_simulated,
  ows.license_status,
  ows.validation_status,
  ows.effective_class_code,
  ic_eff.label_es as effective_class_label,
  ows.effective_severity,
  ows.technical_note,
  ows.validated_by,
  ows.validated_at,
  vf.storage_path as frame_storage_path,
  vf.width as frame_width,
  vf.height as frame_height,
  vf.timestamp_ms,
  vf.survey_timestamp_ms,
  extensions.ST_Y(ows.geom) as lat,
  extensions.ST_X(ows.geom) as lon
from public.observations_with_status ows
join public.indicator_classes ic on ic.code = ows.class_code
join public.indicator_classes ic_eff on ic_eff.code = ows.effective_class_code
join public.video_frames vf on vf.id = ows.frame_id;

grant select on public.observations_map_view to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Traza GPS del relevamiento en GeoJSON (respetando RLS vía security_invoker)
-- ---------------------------------------------------------------------------

create or replace function public.get_survey_track_geojson(
  p_survey_id uuid
)
returns jsonb
language sql
stable
security invoker
set search_path = public, extensions
as $$
  select extensions.ST_AsGeoJSON(track_geom)::jsonb
  from public.surveys
  where id = p_survey_id;
$$;

revoke all on function public.get_survey_track_geojson(uuid) from public, anon;
grant execute on function public.get_survey_track_geojson(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. RPC atómica de validación profesional + transición a 'finalizado'
-- ---------------------------------------------------------------------------

create or replace function public.validate_observation(
  p_observation_id uuid,
  p_decision text,
  p_validated_class_code text default null,
  p_validated_severity text default null,
  p_technical_note text default null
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
    and org_id in (select public.user_org_ids());

  if not found then
    raise exception 'Observación no encontrada o sin permisos';
  end if;

  if p_decision not in ('confirmado', 'corregido', 'rechazado') then
    raise exception 'Decisión de validación inválida: %', p_decision;
  end if;

  if p_decision = 'corregido' and (p_validated_class_code is null or btrim(p_validated_class_code) = '') then
    raise exception 'Debés indicar la clase corregida al marcar una observación como Corregido';
  end if;

  insert into public.observation_validations (
    org_id,
    observation_id,
    decision,
    validated_class_code,
    validated_severity,
    technical_note,
    validated_by,
    validated_at
  )
  values (
    v_obs.org_id,
    v_obs.id,
    p_decision,
    nullif(btrim(coalesce(p_validated_class_code, '')), ''),
    nullif(btrim(coalesce(p_validated_severity, '')), ''),
    nullif(btrim(coalesce(p_technical_note, '')), ''),
    v_uid,
    clock_timestamp()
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
      select 1
      from public.observation_validations ov
      where ov.observation_id = o.id
    );

  if v_unvalidated_count = 0 and v_run.status = 'revision_pendiente' then
    update public.processing_runs
    set
      status = 'finalizado',
      completed_at = now()
    where id = v_run.id;

    insert into public.processing_events (
      org_id,
      run_id,
      from_status,
      to_status,
      message,
      metadata,
      actor_id
    )
    values (
      v_run.org_id,
      v_run.id,
      'revision_pendiente',
      'finalizado',
      'Todas las observaciones de la corrida fueron validadas',
      jsonb_build_object('last_observation_id', v_obs.id, 'decision', p_decision),
      v_uid
    );
  end if;

  return v_validation;
end;
$$;

revoke all on function public.validate_observation(uuid, text, text, text, text) from public, anon;
grant execute on function public.validate_observation(uuid, text, text, text, text) to authenticated, service_role;
