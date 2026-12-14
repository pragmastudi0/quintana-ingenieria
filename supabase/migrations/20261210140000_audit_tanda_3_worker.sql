-- Auditoría 2026-12-10 — Tanda 3 (IA y worker).
--
-- A-07 / B-06: las detecciones crudas de cada tramo se guardan en frame_detections y el
--              agrupamiento se hace una sola vez por corrida, con km de inicio y fin.
-- M-12: pintura con borde izquierdo y derecho por separado; null cuando no es evaluable.
-- M-14: complete_job decide el estado final con la corrida bloqueada (p_settle_run) y
--       finish_detection_segment elige un único trabajo para agrupar la corrida.

-- A-07: km de inicio y fin de cada observación agrupada ----------------------------------------
alter table public.observations
  add column chainage_start_km numeric(8, 3),
  add column chainage_end_km numeric(8, 3);

-- B-06: detecciones crudas por fotograma (insumo del agrupamiento por corrida) -------------------
create table public.frame_detections (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  run_id uuid not null references public.processing_runs(id) on delete cascade,
  frame_id uuid not null references public.video_frames(id) on delete cascade,
  detection_index integer not null check (detection_index >= 0),
  rdd_code text not null,
  class_code text not null references public.indicator_classes(code),
  indicator_group text not null,
  confidence numeric(5, 4) not null check (confidence >= 0 and confidence <= 1),
  bbox_xyxy integer[] not null check (cardinality(bbox_xyxy) = 4),
  proposed_severity text check (proposed_severity in ('baja', 'media', 'alta')),
  model_name text not null,
  model_version text not null,
  created_at timestamptz not null default now(),
  unique (run_id, frame_id, detection_index)
);

create index idx_frame_detections_run on public.frame_detections (run_id);

alter table public.frame_detections enable row level security;

create policy frame_detections_select_org on public.frame_detections
  for select to authenticated
  using (org_id in (select public.user_org_ids()));

revoke all on public.frame_detections from anon, authenticated;
grant select on public.frame_detections to authenticated;

-- M-14: marcas para elegir un único trabajo que agrupa la corrida -------------------------------
alter table public.processing_jobs add column detection_finished_at timestamptz;
alter table public.processing_runs add column grouping_job_id uuid;

-- M-12: borde izquierdo y derecho; null = no evaluable ----------------------------------------
alter table public.frame_paint_metrics
  add column edge_left_pct numeric(5, 2) check (edge_left_pct between 0 and 100),
  add column edge_right_pct numeric(5, 2) check (edge_right_pct between 0 and 100),
  alter column edge_line_continuity_pct drop not null,
  alter column center_line_continuity_pct drop not null;

alter table public.paint_segment_aggregates
  drop constraint paint_segment_aggregates_marking_type_check;
alter table public.paint_segment_aggregates
  add constraint paint_segment_aggregates_marking_type_check
  check (marking_type in ('borde', 'borde_izquierdo', 'borde_derecho', 'eje', 'otras'));

-- M-14: el último tramo de detección en terminar agrupa la corrida --------------------------------
create function public.finish_detection_segment(p_job_id uuid, p_worker_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.processing_jobs%rowtype;
  v_run public.processing_runs%rowtype;
begin
  select * into v_job
  from public.processing_jobs
  where id = p_job_id
  for update;

  if not found then
    raise exception 'Trabajo % no encontrado', p_job_id;
  end if;

  if v_job.status <> 'running' or v_job.locked_by is distinct from p_worker_id then
    raise exception 'El trabajo % no pertenece al worker %', p_job_id, p_worker_id;
  end if;

  -- Con la corrida bloqueada, dos tramos que terminan a la vez se ordenan: el segundo ve al
  -- primero marcado y es el único que agrupa.
  select * into v_run
  from public.processing_runs
  where id = v_job.run_id
  for update;

  if v_run.status = 'cancelado' then
    raise exception 'La corrida % fue cancelada', v_run.id;
  end if;

  update public.processing_jobs
  set detection_finished_at = coalesce(detection_finished_at, now()),
      updated_at = now()
  where id = p_job_id;

  if v_run.grouping_job_id is not null then
    return v_run.grouping_job_id = p_job_id;
  end if;

  -- Falta detectar algún tramo, o falta extraer fotogramas que todavía crearán tramos, o
  -- algún paso falló (la corrida está en error y se reintentará): todavía no se agrupa.
  if exists (
    select 1
    from public.processing_jobs j
    where j.run_id = v_run.id
      and j.id <> p_job_id
      and (
        (j.job_type = 'detect_defects' and j.detection_finished_at is null)
        or j.job_type in ('validate_video', 'extract_frames')
      )
      and j.status in ('queued', 'running', 'failed')
  ) then
    return false;
  end if;

  update public.processing_runs
  set grouping_job_id = p_job_id
  where id = v_run.id;

  return true;
end;
$$;

revoke all on function public.finish_detection_segment(uuid, text) from public, anon, authenticated;
grant execute on function public.finish_detection_segment(uuid, text) to service_role;

-- M-14: complete_job con p_settle_run -------------------------------------------------------
drop function public.complete_job(uuid, text, jsonb, text, text);

CREATE FUNCTION public.complete_job(p_job_id uuid, p_worker_id text, p_next_jobs jsonb DEFAULT '[]'::jsonb, p_run_status text DEFAULT NULL::text, p_event_message text DEFAULT NULL::text, p_settle_run boolean DEFAULT false)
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

  -- Auditoría M-14: con p_settle_run la decisión de «último trabajo» se toma acá, con la
  -- corrida bloqueada (FOR UPDATE más arriba): si no queda otro trabajo en cola o corriendo,
  -- la corrida pasa a revisión; si queda alguno, sigue procesando. Solo se mueven corridas en
  -- curso: nunca se pisa un error, una revisión ya abierta ni una corrida finalizada.
  if p_settle_run then
    if v_run.status in ('video_recibido', 'archivo_validado', 'en_cola', 'procesando', 'analisis_geoespacial') then
      if exists (
        select 1
        from public.processing_jobs j
        where j.run_id = v_run.id
          and j.id <> p_job_id
          and j.status in ('queued', 'running')
      ) then
        p_run_status := 'procesando';
      else
        p_run_status := 'revision_pendiente';
      end if;
    else
      p_run_status := null;
    end if;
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

revoke all on function public.complete_job(uuid, text, jsonb, text, text, boolean) from public, anon, authenticated;
grant execute on function public.complete_job(uuid, text, jsonb, text, text, boolean) to service_role;
