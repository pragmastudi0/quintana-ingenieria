-- Hito 2.4: Línea de tiempo por tramos de 100 m y comparador antes/después por progresiva.

create or replace function public.get_route_timeline_data(
  p_route_id uuid,
  p_direction text,
  p_segment_length_m integer default 100
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, extensions
as $$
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
      count(*) filter (where validation_status <> 'rechazado')::integer as active_observations,
      count(*) filter (where validation_status in ('confirmado', 'corregido', 'rechazado'))::integer as validated_observations,
      bool_or(is_simulated) as has_simulated,
      jsonb_build_object(
        'fisura_longitudinal', count(*) filter (where effective_class_code = 'fisura_longitudinal' and validation_status <> 'rechazado'),
        'fisura_transversal', count(*) filter (where effective_class_code = 'fisura_transversal' and validation_status <> 'rechazado'),
        'piel_de_cocodrilo', count(*) filter (where effective_class_code = 'piel_de_cocodrilo' and validation_status <> 'rechazado'),
        'bache', count(*) filter (where effective_class_code = 'bache' and validation_status <> 'rechazado'),
        'parche', count(*) filter (where effective_class_code = 'parche' and validation_status <> 'rechazado')
      ) as by_class,
      jsonb_build_object(
        'detectado_por_ia', count(*) filter (where validation_status = 'detectado_por_ia'),
        'confirmado', count(*) filter (where validation_status = 'confirmado'),
        'corregido', count(*) filter (where validation_status = 'corregido'),
        'rechazado', count(*) filter (where validation_status = 'rechazado')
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
$$;

revoke all on function public.get_route_timeline_data(uuid, text, integer) from public, anon;
grant execute on function public.get_route_timeline_data(uuid, text, integer) to authenticated, service_role;

create or replace function public.find_nearest_frame_for_chainage(
  p_survey_id uuid,
  p_chainage_km numeric
)
returns jsonb
language sql
stable
security invoker
set search_path = public, extensions
as $$
  select jsonb_build_object(
    'frame_id', vf.id,
    'survey_id', vf.survey_id,
    'run_id', vf.run_id,
    'storage_path', vf.storage_path,
    'is_uploaded_evidence', vf.is_uploaded_evidence,
    'sha256', vf.sha256,
    'chainage_km', vf.chainage_km,
    'lat', extensions.ST_Y(vf.geom),
    'lon', extensions.ST_X(vf.geom),
    'captured_at', vf.captured_at,
    'width', vf.width,
    'height', vf.height,
    'chainage_diff_m', round((abs(vf.chainage_km - p_chainage_km) * 1000.0)::numeric, 2)
  )
  from public.video_frames vf
  where vf.survey_id = p_survey_id
    and vf.chainage_km is not null
    and coalesce(vf.is_off_route, false) = false
  order by
    abs(vf.chainage_km - p_chainage_km) asc,
    vf.is_uploaded_evidence desc,
    vf.timestamp_ms asc
  limit 1;
$$;

revoke all on function public.find_nearest_frame_for_chainage(uuid, numeric) from public, anon;
grant execute on function public.find_nearest_frame_for_chainage(uuid, numeric) to authenticated, service_role;
