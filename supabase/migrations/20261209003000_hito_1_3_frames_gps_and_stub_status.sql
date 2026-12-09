-- Hito 1.3 (+ corrección Hito 1.2):
-- 1. Estado 'paso_no_implementado' / 'not_implemented' para pasos stub (nunca 'revision_pendiente').
-- 2. Metadatos de grabación (recorded_at, rotation_degrees, is_vfr) en survey_videos.
-- 3. Resumen de calidad GPS y fotogramas (quality_summary) en processing_runs.
-- 4. Bucket privado 'survey-frames' con RLS por organización.

-- ---------------------------------------------------------------------------
-- 1. Estados para pasos no implementados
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
      'cancelado',
      'paso_no_implementado'
    )
  );

alter table public.processing_jobs
  drop constraint if exists processing_jobs_status_check;

alter table public.processing_jobs
  add constraint processing_jobs_status_check check (
    status in ('queued', 'running', 'completed', 'failed', 'cancelled', 'not_implemented')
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
      and r.status not in ('cancelado', 'finalizado', 'paso_no_implementado')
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
  where r.status not in ('cancelado', 'finalizado', 'error_recuperable', 'paso_no_implementado')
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

create or replace function public.mark_job_not_implemented(
  p_job_id uuid,
  p_worker_id text,
  p_message text default 'Paso no implementado todavía'
)
returns public.processing_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.processing_jobs%rowtype;
  v_run public.processing_runs%rowtype;
  v_remaining integer;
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
    status = 'not_implemented',
    progress_pct = 0,
    lease_expires_at = null,
    finished_at = now(),
    error_message = p_message,
    updated_at = now()
  where id = p_job_id
  returning * into v_job;

  select count(*)::integer into v_remaining
  from public.processing_jobs
  where run_id = v_job.run_id
    and id <> p_job_id
    and status in ('queued', 'running');

  if v_remaining = 0 then
    update public.processing_runs
    set
      status = 'paso_no_implementado',
      completed_at = now()
    where id = v_run.id;
  end if;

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
    'paso_no_implementado',
    p_message,
    jsonb_build_object(
      'job_type', v_job.job_type,
      'segment_index', v_job.segment_index,
      'worker_id', p_worker_id,
      'not_implemented', true
    )
  );

  return v_job;
end;
$$;

revoke all on function public.mark_job_not_implemented(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mark_job_not_implemented(uuid, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Metadatos de video (iPhone MOV/HEVC/VFR/Rotación) y calidad GPS/fotogramas
-- ---------------------------------------------------------------------------

alter table public.survey_videos
  add column if not exists recorded_at timestamptz,
  add column if not exists rotation_degrees integer not null default 0,
  add column if not exists is_vfr boolean not null default false;

alter table public.processing_runs
  add column if not exists quality_summary jsonb not null default '{}'::jsonb;

-- ---------------------------------------------------------------------------
-- 3. Bucket privado para fotogramas de evidencia JPEG
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'survey-frames',
  'survey-frames',
  false,
  52428800, -- 50 MiB por fotograma JPEG 4K sin recorte
  array['image/jpeg']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "survey_frames_select_org" on storage.objects;
create policy "survey_frames_select_org"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'survey-frames'
    and public.storage_object_org_id(name) in (select public.user_org_ids())
  );
