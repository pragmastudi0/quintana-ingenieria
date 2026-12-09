-- Correcciones post-prueba real Hito 1.3:
-- 1. Estado 'error_no_recuperable' y parámetro p_non_recoverable en fail_job (p. ej. 400/404).
-- 2. Retiro de NMEA en surveys.gps_source ('gpmf', 'gpx', 'none') y umbrales configurables en quality_config.
-- 3. Seguimiento de tamaño de archivo y bandera is_uploaded_evidence en video_frames
--    (los fotogramas se mantienen en caché local; solo evidencias con detecciones suben a survey-frames).

-- ---------------------------------------------------------------------------
-- 1. Error no recuperable en corridas y trabajos
-- ---------------------------------------------------------------------------

alter table public.processing_runs
  drop constraint if exists processing_runs_status_check;

alter table public.processing_runs
  add constraint processing_runs_status_check check (
    status in (
      'video_recibido',
      'archivo_validado',
      'en_cola',
      'procesando',
      'analisis_geoespacial',
      'revision_pendiente',
      'finalizado',
      'error_recuperable',
      'error_no_recuperable',
      'cancelado',
      'paso_no_implementado'
    )
  );

create or replace function public.reap_expired_jobs()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.processing_jobs%rowtype;
  v_prev_run_status text;
  v_count integer := 0;
begin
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
$$;

create or replace function public.claim_next_job(
  p_worker_id text,
  p_lease_seconds integer default 60,
  p_job_types text[] default null
)
returns setof public.processing_jobs
language plpgsql
security definer
set search_path = public
as $$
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
  where r.status not in ('cancelado', 'finalizado', 'error_recuperable', 'error_no_recuperable', 'paso_no_implementado')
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
$$;

drop function if exists public.fail_job(uuid, text, text, integer);

create or replace function public.fail_job(
  p_job_id uuid,
  p_worker_id text,
  p_error_message text,
  p_base_backoff_seconds integer default 30,
  p_non_recoverable boolean default false
)
returns public.processing_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.processing_jobs%rowtype;
  v_run public.processing_runs%rowtype;
  v_backoff_seconds integer;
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

  select * into v_run
  from public.processing_runs
  where id = v_job.run_id
  for update;

  if v_run.status = 'cancelado' then
    update public.processing_jobs
    set
      status = 'cancelled',
      locked_by = null,
      lease_expires_at = null,
      finished_at = now(),
      updated_at = now()
    where id = p_job_id
    returning * into v_job;
    return v_job;
  end if;

  if p_non_recoverable then
    update public.processing_jobs
    set
      status = 'failed',
      locked_by = null,
      lease_expires_at = null,
      finished_at = now(),
      error_message = p_error_message,
      updated_at = now()
    where id = p_job_id
    returning * into v_job;

    update public.processing_runs
    set
      status = 'error_no_recuperable',
      completed_at = now()
    where id = v_run.id;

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
      'error_no_recuperable',
      p_error_message,
      jsonb_build_object(
        'attempt', v_job.attempts,
        'max_attempts', v_job.max_attempts,
        'segment_index', v_job.segment_index,
        'non_recoverable', true
      )
    );
  elsif v_job.attempts < v_job.max_attempts then
    v_backoff_seconds := greatest(0, p_base_backoff_seconds) * (power(2, greatest(0, v_job.attempts - 1))::integer);

    update public.processing_jobs
    set
      status = 'queued',
      locked_by = null,
      lease_expires_at = null,
      error_message = p_error_message,
      available_at = now() + make_interval(secs => v_backoff_seconds),
      updated_at = now()
    where id = p_job_id
    returning * into v_job;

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
      v_run.status,
      'Reintento programado en ' || v_backoff_seconds || ' s: ' || p_error_message,
      jsonb_build_object(
        'attempt', v_job.attempts,
        'max_attempts', v_job.max_attempts,
        'backoff_seconds', v_backoff_seconds,
        'segment_index', v_job.segment_index
      )
    );
  else
    update public.processing_jobs
    set
      status = 'failed',
      locked_by = null,
      lease_expires_at = null,
      finished_at = now(),
      error_message = p_error_message,
      updated_at = now()
    where id = p_job_id
    returning * into v_job;

    update public.processing_runs
    set status = 'error_recuperable'
    where id = v_run.id;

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
      'error_recuperable',
      p_error_message,
      jsonb_build_object(
        'attempt', v_job.attempts,
        'max_attempts', v_job.max_attempts,
        'segment_index', v_job.segment_index
      )
    );
  end if;

  return v_job;
end;
$$;

revoke all on function public.fail_job(uuid, text, text, integer, boolean) from public, anon, authenticated;
grant execute on function public.fail_job(uuid, text, text, integer, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Retirar NMEA y agregar quality_config en surveys
-- ---------------------------------------------------------------------------

update public.surveys
set gps_source = 'none'
where gps_source = 'nmea';

alter table public.surveys
  drop constraint if exists surveys_gps_source_check;

alter table public.surveys
  add constraint surveys_gps_source_check check (gps_source in ('gpmf', 'gpx', 'none'));

alter table public.surveys
  add column if not exists quality_config jsonb not null default '{}'::jsonb;

-- ---------------------------------------------------------------------------
-- 3. Caché local vs evidencia subida en video_frames
-- ---------------------------------------------------------------------------

alter table public.video_frames
  add column if not exists file_size_bytes bigint,
  add column if not exists is_uploaded_evidence boolean not null default false;
