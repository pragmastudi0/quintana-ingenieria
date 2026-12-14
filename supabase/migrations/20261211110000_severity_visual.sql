-- Severidad visual (pedido del 2026-12-10; reemplaza la severidad derivada de la confianza, M-11).
-- La severidad efectiva es solo la que asigna el ingeniero al validar (opcional). La columna
-- observations.proposed_severity queda como registro histórico (es inmutable) y el worker ya
-- no la completa; no se usa en ninguna vista ni pantalla.

create or replace view public.observations_with_status
with (security_invoker = true) as
 SELECT o.id, o.org_id, o.survey_id, o.video_id, o.run_id, o.frame_id, o.detection_index,
    o.indicator_group, o.class_code, o.proposed_severity, o.confidence, o.bbox, o.metrics, o.geom,
    o.chainage_km, o.chainage_is_estimated, o.position_confidence, o.observed_at, o.model_name,
    o.model_version, o.created_at, r.is_simulated, r.license_status,
    COALESCE(v.decision, 'detectado_por_ia'::text) AS validation_status,
    COALESCE(v.validated_class_code, o.class_code) AS effective_class_code,
    v.validated_severity AS effective_severity,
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

-- Etiquetas de severidad para un futuro modelo (no se entrena nada todavía).
create view public.severity_labels
with (security_invoker = true) as
select
  ows.org_id,
  ows.id as observation_id,
  ows.run_id,
  ows.frame_id,
  vf.storage_path as frame_storage_path,
  vf.sha256 as frame_sha256,
  vf.width as frame_width,
  vf.height as frame_height,
  ows.bbox,
  ows.effective_class_code as class_code,
  ows.effective_severity as severity,
  ows.validation_status,
  ows.validated_by,
  ows.validated_at
from public.observations_with_status ows
join public.video_frames vf on vf.id = ows.frame_id
where ows.validation_status in ('confirmado', 'corregido')
  and ows.effective_severity is not null
  and not coalesce(ows.is_simulated, false);

revoke all on public.severity_labels from anon;
grant select on public.severity_labels to authenticated, service_role;

-- Línea de tiempo: suma las observaciones validadas (para el índice por tramo de 100 m).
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
  v_validated jsonb;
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
  ),
  validated_rows as (
    select
      ts.id as survey_id,
      ts.survey_date,
      ows.id,
      coalesce(fcv.chainage_km, ows.chainage_km) as chainage_km,
      obs.chainage_start_km,
      obs.chainage_end_km,
      ows.effective_class_code,
      ows.effective_severity,
      ows.validation_status,
      ows.frame_id,
      ows.bbox,
      vf.width as frame_width,
      vf.height as frame_height
    from target_surveys ts
    join public.observations_with_status ows on ows.survey_id = ts.id
    join public.observations obs on obs.id = ows.id
    join public.video_frames vf on vf.id = ows.frame_id
    left join public.survey_chainage_calibrations scc on scc.survey_id = ts.id and scc.is_active = true
    left join public.frame_chainage_versions fcv on fcv.calibration_id = scc.id and fcv.frame_id = ows.frame_id
    where (ts.latest_run_id is null or ows.run_id = ts.latest_run_id)
      and ows.validation_status in ('confirmado', 'corregido')
      and coalesce(fcv.chainage_km, ows.chainage_km) is not null
      and coalesce(obs.is_off_route, false) = false
  )
  select
    coalesce((select jsonb_agg(to_jsonb(ts) order by ts.survey_date asc, ts.created_at asc) from target_surveys ts), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(oa) order by oa.segment_km_start asc) from obs_agg oa), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(pr) order by pr.segment_km_start asc, pr.marking_type asc) from paint_rows pr), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(vr) order by vr.chainage_km asc) from validated_rows vr), '[]'::jsonb)
  into v_surveys, v_pavement, v_paint, v_validated;

  return jsonb_build_object(
    'route', v_route,
    'direction', p_direction,
    'segment_length_m', p_segment_length_m,
    'surveys', v_surveys,
    'pavement_segments', v_pavement,
    'paint_segments', v_paint,
    'validated_observations', v_validated
  );
end;
$function$;
