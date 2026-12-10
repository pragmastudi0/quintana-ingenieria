-- Auditoría 2026-12-10 — Tanda 2: progresivas y GPS.
-- A-04: save_survey_chainage_calibration valida que el video de referencia sea del relevamiento.
-- A-05: referencia lineal en UTM 20S (EPSG:32720); extrapolación desde el mojón más cercano;
--       sin mojones de ruta la confianza es none.
-- M-06: recalculate_chainage corre sobre corridas finalizadas y se encola al cerrar una corrida
--       que estaba en curso cuando cambió la calibración.
-- M-07: no se guarda una calibración con 2 mojones que contradice el sentido declarado.

-- A-05: fracción de los mojones sobre el eje en métrico.
create or replace function public.sync_milestone_axis_fraction()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_axis extensions.geometry(LineString, 4326);
begin
  select axis_geom into v_axis
  from public.routes
  where id = new.route_id;

  if v_axis is not null then
    new.axis_fraction := extensions.ST_LineLocatePoint(
      extensions.ST_Transform(v_axis, 32720),
      extensions.ST_Transform(new.geom, 32720)
    );
  else
    new.axis_fraction := null;
  end if;

  return new;
end;
$$;

create or replace function public.recompute_route_milestones_fraction()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if new.axis_geom is distinct from old.axis_geom then
    update public.route_milestones
    set axis_fraction = case
      when new.axis_geom is not null then extensions.ST_LineLocatePoint(
        extensions.ST_Transform(new.axis_geom, 32720),
        extensions.ST_Transform(geom, 32720)
      )
      else null
    end
    where route_id = new.id;
  end if;
  return new;
end;
$$;

-- Las fracciones guardadas se recalculan una vez con el criterio métrico.
update public.route_milestones rm
set axis_fraction = extensions.ST_LineLocatePoint(
  extensions.ST_Transform(r.axis_geom, 32720),
  extensions.ST_Transform(rm.geom, 32720)
)
from public.routes r
where r.id = rm.route_id
  and r.axis_geom is not null;

CREATE OR REPLACE FUNCTION public.project_point_on_route(p_route_id uuid, p_lon double precision, p_lat double precision, p_heading_deg double precision DEFAULT NULL::double precision, p_max_distance_m double precision DEFAULT NULL::double precision)
 RETURNS TABLE(chainage_km numeric, position_confidence text, axis_distance_m numeric, is_off_route boolean, detected_direction text, axis_fraction double precision)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_route public.routes%rowtype;
  v_pt extensions.geometry(Point, 4326);
  v_dist_m double precision;
  v_threshold_m double precision;
  v_frac double precision;
  v_len_m double precision;
  v_m_prev public.route_milestones%rowtype;
  v_m_next public.route_milestones%rowtype;
  v_has_prev boolean := false;
  v_has_next boolean := false;
  v_milestones_count integer := 0;
  v_min_frac double precision;
  v_max_frac double precision;
  v_chainage numeric(8, 3);
  v_conf text := 'none';
  v_dir text := null;
  v_f0 double precision;
  v_f1 double precision;
  v_p0 extensions.geometry(Point, 4326);
  v_p1 extensions.geometry(Point, 4326);
  v_axis_az double precision;
  v_diff double precision;
  v_axis_m extensions.geometry;
  v_near public.route_milestones%rowtype;
  v_sign double precision := 1.0;
  v_first public.route_milestones%rowtype;
  v_last public.route_milestones%rowtype;
begin
  select * into v_route
  from public.routes
  where id = p_route_id
    and (auth.uid() is null or org_id in (select public.user_org_ids()));

  if not found or v_route.axis_geom is null then
    return query select
      null::numeric(8, 3),
      'none'::text,
      null::numeric(8, 2),
      false,
      null::text,
      null::double precision;
    return;
  end if;

  if p_lon is null or p_lat is null then
    return query select
      null::numeric(8, 3),
      'none'::text,
      null::numeric(8, 2),
      false,
      null::text,
      null::double precision;
    return;
  end if;

  v_pt := extensions.ST_SetSRID(extensions.ST_MakePoint(p_lon, p_lat), 4326);
  v_dist_m := extensions.ST_Distance(v_route.axis_geom::extensions.geography, v_pt::extensions.geography);
  v_threshold_m := coalesce(p_max_distance_m, v_route.off_route_threshold_m::double precision, 30.0);

  if v_dist_m > v_threshold_m then
    return query select
      null::numeric(8, 3),
      'none'::text,
      round(v_dist_m::numeric, 2),
      true,
      null::text,
      null::double precision;
    return;
  end if;

  -- Auditoría A-05: la fracción se calcula en un SRID métrico (UTM 20S, EPSG:32720; ver
  -- docs/DECISIONES.md). En grados, un eje quebrado daba errores de decenas de metros.
  v_axis_m := extensions.ST_Transform(v_route.axis_geom, 32720);
  v_frac := extensions.ST_LineLocatePoint(v_axis_m, extensions.ST_Transform(v_pt, 32720));
  v_len_m := extensions.ST_Length(v_route.axis_geom::extensions.geography);

  select count(*), min(rm.axis_fraction), max(rm.axis_fraction)
  into v_milestones_count, v_min_frac, v_max_frac
  from public.route_milestones rm
  where rm.route_id = p_route_id
    and rm.axis_fraction is not null;

  select rm.* into v_m_prev
  from public.route_milestones rm
  where rm.route_id = p_route_id
    and rm.axis_fraction is not null
    and rm.axis_fraction <= v_frac
  order by rm.axis_fraction desc
  limit 1;
  v_has_prev := found;

  select rm.* into v_m_next
  from public.route_milestones rm
  where rm.route_id = p_route_id
    and rm.axis_fraction is not null
    and rm.axis_fraction >= v_frac
  order by rm.axis_fraction asc
  limit 1;
  v_has_next := found;

  if v_milestones_count >= 2 and v_has_prev and v_has_next and v_m_prev.id <> v_m_next.id and abs(v_m_next.axis_fraction - v_m_prev.axis_fraction) > 1e-9 then
    v_chainage := round(
      (
        v_m_prev.km::double precision
        + ((v_frac - v_m_prev.axis_fraction) / (v_m_next.axis_fraction - v_m_prev.axis_fraction))
        * (v_m_next.km::double precision - v_m_prev.km::double precision)
      )::numeric,
      3
    );
    v_conf := 'B';
  elsif v_milestones_count >= 2 and v_has_prev and v_has_next and v_m_prev.id = v_m_next.id and v_frac >= v_min_frac and v_frac <= v_max_frac then
    v_chainage := round(v_m_prev.km, 3);
    v_conf := 'B';
  elsif v_milestones_count >= 1 then
    -- Fuera del rango de mojones (o con uno solo): se extrapola desde el mojón más cercano con
    -- su km y la distancia métrica sobre el eje. El signo sale de los mojones; con uno solo se
    -- asume que el km crece en el sentido de digitalización del eje.
    select rm.* into v_near
    from public.route_milestones rm
    where rm.route_id = p_route_id
      and rm.axis_fraction is not null
    order by abs(rm.axis_fraction - v_frac) asc, rm.km asc
    limit 1;

    if v_milestones_count >= 2 then
      select rm.* into v_first from public.route_milestones rm
      where rm.route_id = p_route_id and rm.axis_fraction is not null
      order by rm.axis_fraction asc, rm.km asc limit 1;
      select rm.* into v_last from public.route_milestones rm
      where rm.route_id = p_route_id and rm.axis_fraction is not null
      order by rm.axis_fraction desc, rm.km desc limit 1;
      if v_last.km < v_first.km then
        v_sign := -1.0;
      end if;
    end if;

    v_chainage := round(
      (v_near.km::double precision + v_sign * ((v_frac - v_near.axis_fraction) * v_len_m) / 1000.0)::numeric,
      3
    );
    v_conf := 'C';
  else
    -- Sin mojones de ruta no hay referencia de km: no se inventa una progresiva.
    v_chainage := null;
    v_conf := 'none';
  end if;

  if p_heading_deg is not null and v_len_m > 0 then
    v_f0 := greatest(0.0, v_frac - 0.001);
    v_f1 := least(1.0, v_frac + 0.001);
    if v_f1 <= v_f0 then
      v_f0 := 0.0;
      v_f1 := 1.0;
    end if;
    v_p0 := extensions.ST_Transform(extensions.ST_LineInterpolatePoint(v_axis_m, v_f0), 4326);
    v_p1 := extensions.ST_Transform(extensions.ST_LineInterpolatePoint(v_axis_m, v_f1), 4326);
    if not extensions.ST_Equals(v_p0, v_p1) then
      v_axis_az := degrees(extensions.ST_Azimuth(v_p0::extensions.geography, v_p1::extensions.geography));
      v_diff := abs(mod(((p_heading_deg - v_axis_az + 540.0)::numeric), 360.0) - 180.0);
      if v_diff <= 90.0 then
        v_dir := 'ascendente';
      else
        v_dir := 'descendente';
      end if;
    end if;
  end if;

  return query select
    v_chainage,
    v_conf,
    round(v_dist_m::numeric, 2),
    false,
    v_dir,
    v_frac;
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_survey_chainage_calibration(p_survey_id uuid, p_direction text, p_milestones jsonb, p_correction_factor numeric DEFAULT 1.0, p_gps_time_offset_seconds numeric DEFAULT NULL::numeric, p_suggested_offset_seconds numeric DEFAULT NULL::numeric, p_sync_assumed_start boolean DEFAULT false, p_factor_tolerance numeric DEFAULT 0.05, p_route_diff_threshold_m numeric DEFAULT 50.0, p_warnings jsonb DEFAULT '[]'::jsonb, p_route_comparison jsonb DEFAULT NULL::jsonb, p_video_id uuid DEFAULT NULL::uuid, p_enqueue_recalculate boolean DEFAULT true)
 RETURNS survey_chainage_calibrations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_uid uuid;
  v_survey public.surveys%rowtype;
  v_count integer;
  v_mode text;
  v_next_ver integer;
  v_cal public.survey_chainage_calibrations%rowtype;
  v_item jsonb;
  v_slot text;
  v_method text;
  v_lon double precision;
  v_lat double precision;
  v_geom extensions.geometry(Point, 4326);
  v_run public.processing_runs%rowtype;
  v_job_key text;
  v_a jsonb;
  v_b jsonb;
  v_sign double precision;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Debés iniciar sesión para guardar la referencia de progresivas';
  end if;

  if p_direction not in ('ascendente', 'descendente') then
    raise exception 'Sentido inválido: %', p_direction;
  end if;

  select * into v_survey
  from public.surveys
  where id = p_survey_id
    and public.user_has_role(org_id, array['admin','validator','operator']);

  if not found then
    raise exception 'Relevamiento no encontrado o sin permisos';
  end if;

  if p_milestones is null or jsonb_typeof(p_milestones) <> 'array' then
    raise exception 'p_milestones debe ser un arreglo JSON';
  end if;

  v_count := jsonb_array_length(p_milestones);
  if v_count not in (1, 2) then
    raise exception 'Debe indicarse 1 o 2 mojones de referencia';
  end if;

  v_mode := case when v_count = 1 then 'single_milestone' else 'two_milestones' end;

  -- Auditoría A-04: el instante del mojón se ancla a este video; debe ser del relevamiento.
  if p_video_id is not null and not exists (
    select 1 from public.survey_videos v
    where v.id = p_video_id and v.survey_id = v_survey.id
  ) then
    raise exception 'El video de referencia de los mojones no pertenece a este relevamiento';
  end if;

  -- Auditoría M-07: con 2 mojones, si el sentido declarado contradice el orden de los datos
  -- (km y distancia sobre el GPX), no se guarda.
  if v_count = 2 then
    select value into v_a from jsonb_array_elements(p_milestones) where upper(value->>'slot') = 'A';
    select value into v_b from jsonb_array_elements(p_milestones) where upper(value->>'slot') = 'B';
    if v_a is not null and v_b is not null
       and nullif(v_a->>'track_distance_m', '') is not null
       and nullif(v_b->>'track_distance_m', '') is not null then
      v_sign := ((v_b->>'km')::double precision - (v_a->>'km')::double precision)
        * ((v_b->>'track_distance_m')::double precision - (v_a->>'track_distance_m')::double precision);
      if (p_direction = 'ascendente' and v_sign <= 0) or (p_direction = 'descendente' and v_sign >= 0) then
        raise exception 'El sentido declarado (%) contradice los mojones: de km % a km % la progresiva va al revés. Corregí el sentido o los mojones.',
          p_direction, v_a->>'km', v_b->>'km';
      end if;
    end if;
  end if;

  update public.survey_chainage_calibrations
  set is_active = false
  where survey_id = v_survey.id
    and is_active = true;

  select coalesce(max(version), 0) + 1
  into v_next_ver
  from public.survey_chainage_calibrations
  where survey_id = v_survey.id;

  insert into public.survey_chainage_calibrations (
    org_id,
    survey_id,
    video_id,
    version,
    is_active,
    direction,
    calibration_mode,
    correction_factor,
    gps_time_offset_seconds,
    suggested_offset_seconds,
    sync_assumed_start,
    factor_tolerance,
    route_diff_threshold_m,
    warnings,
    route_comparison,
    created_by
  )
  values (
    v_survey.org_id,
    v_survey.id,
    p_video_id,
    v_next_ver,
    true,
    p_direction,
    v_mode,
    case when v_mode = 'single_milestone' then 1.0 else greatest(0.01, coalesce(p_correction_factor, 1.0)) end,
    coalesce(p_gps_time_offset_seconds, v_survey.gps_time_offset_seconds, 0.0),
    p_suggested_offset_seconds,
    coalesce(p_sync_assumed_start, false),
    greatest(0.001, coalesce(p_factor_tolerance, 0.05)),
    greatest(1.0, coalesce(p_route_diff_threshold_m, 50.0)),
    coalesce(p_warnings, '[]'::jsonb),
    p_route_comparison,
    v_uid
  )
  returning * into v_cal;

  for v_item in select value from jsonb_array_elements(p_milestones) loop
    v_slot := upper(coalesce(v_item->>'slot', ''));
    if v_slot not in ('A', 'B') then
      raise exception 'Slot de mojón inválido: %', v_slot;
    end if;
    v_method := coalesce(v_item->>'method', 'video_time');
    if v_method not in ('video_time', 'coordinate') then
      raise exception 'Método de mojón inválido: %', v_method;
    end if;

    v_lon := nullif(v_item->>'lon', '')::double precision;
    v_lat := nullif(v_item->>'lat', '')::double precision;
    v_geom := case
      when v_lon is not null and v_lat is not null then
        extensions.ST_SetSRID(extensions.ST_MakePoint(v_lon, v_lat), 4326)
      else null
    end;

    insert into public.survey_reference_milestones (
      org_id,
      calibration_id,
      survey_id,
      slot,
      km,
      method,
      video_time_seconds,
      ahead_offset_meters,
      geom,
      track_distance_m,
      snapshot_storage_path,
      snapshot_sha256
    )
    values (
      v_survey.org_id,
      v_cal.id,
      v_survey.id,
      v_slot,
      (v_item->>'km')::numeric(8, 3),
      v_method,
      nullif(v_item->>'video_time_seconds', '')::numeric(12, 3),
      coalesce(nullif(v_item->>'ahead_offset_meters', '')::numeric(8, 2), 0.0),
      v_geom,
      nullif(v_item->>'track_distance_m', '')::numeric(12, 3),
      nullif(v_item->>'snapshot_storage_path', ''),
      nullif(v_item->>'snapshot_sha256', '')
    );
  end loop;

  update public.surveys
  set
    direction = p_direction,
    gps_time_offset_seconds = coalesce(p_gps_time_offset_seconds, gps_time_offset_seconds)
  where id = v_survey.id;

  if coalesce(p_enqueue_recalculate, true) then
    for v_run in
      select *
      from public.processing_runs
      where survey_id = v_survey.id
        and status in ('revision_pendiente', 'finalizado')
    loop
      v_job_key := v_run.id::text || ':recalculate_chainage:v' || v_cal.version::text;
      insert into public.processing_jobs (
        org_id,
        run_id,
        video_id,
        job_type,
        segment_index,
        segment_start_seconds,
        segment_end_seconds,
        idempotency_key,
        status,
        payload
      )
      values (
        v_survey.org_id,
        v_run.id,
        v_run.video_id,
        'recalculate_chainage',
        0,
        0,
        0,
        v_job_key,
        'queued',
        jsonb_build_object('calibration_id', v_cal.id, 'version', v_cal.version)
      )
      on conflict (idempotency_key) do nothing;
    end loop;
  end if;

  return v_cal;
end;
$function$;

CREATE OR REPLACE FUNCTION public.claim_next_job(p_worker_id text, p_lease_seconds integer DEFAULT 60, p_job_types text[] DEFAULT NULL::text[])
 RETURNS SETOF processing_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_candidate public.processing_jobs%rowtype;
  v_claimed public.processing_jobs%rowtype;
  v_was_expired boolean;
begin
  perform public.reap_expired_jobs();

  select j.*
  into v_candidate
  from public.processing_jobs j
  join public.processing_runs r on r.id = j.run_id
  where (
      r.status not in ('cancelado', 'finalizado', 'error_recuperable', 'error_no_recuperable', 'paso_no_implementado')
      -- Auditoría M-06: el recálculo de progresivas también corre sobre corridas finalizadas.
      or (j.job_type = 'recalculate_chainage' and r.status = 'finalizado')
    )
    and (p_job_types is null or j.job_type = any(p_job_types))
    and (
      (j.status = 'queued' and j.available_at <= now())
      or (j.status = 'running' and j.lease_expires_at is not null and j.lease_expires_at < now() and j.attempts < j.max_attempts)
    )
  order by j.available_at asc, j.created_at asc, j.segment_index asc
  limit 1
  for update of j skip locked;

  if not found then
    return;
  end if;

  v_was_expired := (v_candidate.status = 'running');

  update public.processing_jobs
  set
    status = 'running',
    attempts = attempts + 1,
    locked_by = p_worker_id,
    lease_expires_at = now() + make_interval(secs => greatest(1, p_lease_seconds)),
    started_at = coalesce(started_at, now()),
    updated_at = now()
  where id = v_candidate.id
  returning * into v_claimed;

  update public.processing_runs
  set started_at = coalesce(started_at, now())
  where id = v_claimed.run_id;

  if v_was_expired then
    insert into public.processing_events (
      org_id,
      run_id,
      job_id,
      from_status,
      to_status,
      message,
      metadata
    )
    values (
      v_claimed.org_id,
      v_claimed.run_id,
      v_claimed.id,
      'procesando',
      'procesando',
      'Trabajo retomado por otro worker tras vencimiento del arrendamiento',
      jsonb_build_object(
        'previous_worker', v_candidate.locked_by,
        'new_worker', p_worker_id,
        'attempt', v_claimed.attempts,
        'segment_index', v_claimed.segment_index
      )
    );
  end if;

  return next v_claimed;
end;
$function$;

CREATE OR REPLACE FUNCTION public.complete_job(p_job_id uuid, p_worker_id text, p_next_jobs jsonb DEFAULT '[]'::jsonb, p_run_status text DEFAULT NULL::text, p_event_message text DEFAULT NULL::text)
 RETURNS processing_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_job public.processing_jobs%rowtype;
  v_run public.processing_runs%rowtype;
  v_item jsonb;
  v_next_status text;
  v_cal public.survey_chainage_calibrations%rowtype;
begin
  select * into v_job
  from public.processing_jobs
  where id = p_job_id
  for update;

  if not found then
    raise exception 'Trabajo % no encontrado', p_job_id;
  end if;

  if v_job.status <> 'running' or v_job.locked_by is distinct from p_worker_id then
    raise exception 'El trabajo % no pertenece al worker % (estado actual: %)', p_job_id, p_worker_id, v_job.status;
  end if;

  select * into v_run
  from public.processing_runs
  where id = v_job.run_id
  for update;

  if v_run.status = 'cancelado' then
    raise exception 'La corrida % fue cancelada', v_run.id;
  end if;

  update public.processing_jobs
  set
    status = 'completed',
    progress_pct = 100,
    lease_expires_at = null,
    finished_at = now(),
    error_message = null,
    updated_at = now()
  where id = p_job_id
  returning * into v_job;

  if p_next_jobs is not null and jsonb_typeof(p_next_jobs) = 'array' then
    for v_item in select value from jsonb_array_elements(p_next_jobs)
    loop
      insert into public.processing_jobs (
        org_id,
        run_id,
        video_id,
        job_type,
        segment_index,
        segment_start_seconds,
        segment_end_seconds,
        idempotency_key,
        status,
        payload
      )
      values (
        v_job.org_id,
        v_job.run_id,
        v_job.video_id,
        v_item ->> 'job_type',
        coalesce((v_item ->> 'segment_index')::integer, 0),
        (v_item ->> 'segment_start_seconds')::numeric,
        (v_item ->> 'segment_end_seconds')::numeric,
        v_item ->> 'idempotency_key',
        'queued',
        coalesce(v_item -> 'payload', '{}'::jsonb)
      )
      on conflict (idempotency_key) do nothing;
    end loop;
  end if;

  v_next_status := coalesce(p_run_status, v_run.status);

  if p_run_status is not null and p_run_status <> v_run.status then
    update public.processing_runs
    set
      status = p_run_status,
      completed_at = case
        when p_run_status in ('revision_pendiente', 'finalizado') then now()
        else completed_at
      end
    where id = v_run.id;
  end if;

  -- Auditoría M-06: si la calibración activa se guardó después de crear la corrida, parte de
  -- sus fotogramas pudo usar la versión anterior. Al cerrarla se encola el recálculo con la
  -- versión activa (misma clave que usa save_survey_chainage_calibration, sin duplicados).
  if p_run_status in ('revision_pendiente', 'finalizado') and p_run_status <> v_run.status then
    select c.* into v_cal
    from public.survey_chainage_calibrations c
    where c.survey_id = v_run.survey_id
      and c.is_active = true
      and c.created_at > v_run.created_at
    limit 1;

    if found then
      insert into public.processing_jobs (
        org_id,
        run_id,
        video_id,
        job_type,
        segment_index,
        segment_start_seconds,
        segment_end_seconds,
        idempotency_key,
        status,
        payload
      )
      values (
        v_run.org_id,
        v_run.id,
        v_run.video_id,
        'recalculate_chainage',
        0,
        0,
        0,
        v_run.id::text || ':recalculate_chainage:v' || v_cal.version::text,
        'queued',
        jsonb_build_object('calibration_id', v_cal.id, 'version', v_cal.version)
      )
      on conflict (idempotency_key) do nothing;
    end if;
  end if;

  if (p_run_status is not null and p_run_status <> v_run.status) or p_event_message is not null then
    insert into public.processing_events (
      org_id,
      run_id,
      job_id,
      from_status,
      to_status,
      message,
      metadata
    )
    values (
      v_job.org_id,
      v_job.run_id,
      v_job.id,
      v_run.status,
      v_next_status,
      coalesce(p_event_message, 'Paso completado: ' || v_job.job_type),
      jsonb_build_object(
        'job_type', v_job.job_type,
        'segment_index', v_job.segment_index,
        'worker_id', p_worker_id
      )
    );
  end if;

  return v_job;
end;
$function$;

CREATE OR REPLACE FUNCTION public.reap_expired_jobs()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_job public.processing_jobs%rowtype;
  v_prev_run_status text;
  v_count integer := 0;
begin
  -- Auditoría M-06: un recálculo vencido sobre una corrida finalizada se da por fallido sin
  -- tocar el estado de la corrida (que ya está cerrada).
  update public.processing_jobs j
  set
    status = 'failed',
    locked_by = null,
    lease_expires_at = null,
    finished_at = now(),
    error_message = coalesce(j.error_message, 'El recálculo de progresivas agotó los reintentos'),
    updated_at = now()
  from public.processing_runs r
  where r.id = j.run_id
    and r.status = 'finalizado'
    and j.job_type = 'recalculate_chainage'
    and j.status = 'running'
    and j.lease_expires_at is not null
    and j.lease_expires_at < now()
    and j.attempts >= j.max_attempts;

  for v_job in
    select j.*
    from public.processing_jobs j
    join public.processing_runs r on r.id = j.run_id
    where j.status = 'running'
      and j.lease_expires_at is not null
      and j.lease_expires_at < now()
      and j.attempts >= j.max_attempts
      and r.status not in ('cancelado', 'finalizado', 'paso_no_implementado', 'error_no_recuperable')
    for update of j skip locked
  loop
    update public.processing_jobs
    set
      status = 'failed',
      locked_by = null,
      lease_expires_at = null,
      finished_at = now(),
      error_message = coalesce(
        error_message,
        'El worker dejó de responder y se agotaron los reintentos máximos'
      ),
      updated_at = now()
    where id = v_job.id;

    select status into v_prev_run_status
    from public.processing_runs
    where id = v_job.run_id
    for update;

    update public.processing_runs
    set status = 'error_recuperable'
    where id = v_job.run_id
      and status <> 'cancelado';

    insert into public.processing_events (
      org_id,
      run_id,
      job_id,
      from_status,
      to_status,
      message,
      metadata
    )
    values (
      v_job.org_id,
      v_job.run_id,
      v_job.id,
      v_prev_run_status,
      'error_recuperable',
      'El worker dejó de responder tras agotar el máximo de reintentos',
      jsonb_build_object(
        'job_type', v_job.job_type,
        'segment_index', v_job.segment_index,
        'attempts', v_job.attempts
      )
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$function$;
