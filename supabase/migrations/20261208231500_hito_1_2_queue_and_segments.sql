-- Hito 1.2: Cola transaccional por tramos de tiempo (FOR UPDATE SKIP LOCKED),
-- arrendamientos renovables, backoff exponencial, cancelación, reintento y reprocesamiento.

-- 1. Metadatos de tramos y ejecución en processing_jobs
alter table public.processing_jobs
  add column if not exists segment_start_seconds numeric(12, 3),
  add column if not exists segment_end_seconds numeric(12, 3),
  add column if not exists started_at timestamptz,
  add column if not exists finished_at timestamptz;

-- 2. Actualizar start_survey_processing para encolar el job inicial 'validate_video'
create or replace function public.start_survey_processing(
  p_survey_id uuid,
  p_model_name text default 'mock',
  p_model_version text default '0.1.0',
  p_pipeline_version text default '1.0'
)
returns setof public.processing_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_survey public.surveys%rowtype;
  v_video public.survey_videos%rowtype;
  v_run public.processing_runs%rowtype;
  v_run_key text;
  v_job_key text;
  v_license_status text;
  v_uploaded_count integer;
  v_uploading_count integer;
begin
  if auth.uid() is null then
    raise exception 'Debés iniciar sesión para iniciar el procesamiento';
  end if;

  select *
  into v_survey
  from public.surveys
  where id = p_survey_id
    and org_id in (select public.user_org_ids());

  if not found then
    raise exception 'Relevamiento no encontrado o sin permisos';
  end if;

  select
    count(*) filter (where upload_status = 'uploaded'),
    count(*) filter (where upload_status = 'uploading')
  into v_uploaded_count, v_uploading_count
  from public.survey_videos
  where survey_id = p_survey_id;

  if v_uploaded_count = 0 then
    raise exception 'El relevamiento no tiene videos cargados listos para procesar';
  end if;

  if v_uploading_count > 0 then
    raise exception 'Esperá a que terminen o pausá los videos en curso antes de iniciar el procesamiento';
  end if;

  v_license_status := case
    when p_model_name = 'mock' then 'simulated'
    else 'internal_review'
  end;

  for v_video in
    select *
    from public.survey_videos
    where survey_id = p_survey_id
      and upload_status = 'uploaded'
    order by chapter_index asc
  loop
    v_run_key := v_video.id::text || ':' || p_pipeline_version || ':' || p_model_name || ':' || p_model_version;

    insert into public.processing_runs (
      org_id,
      survey_id,
      video_id,
      pipeline_version,
      model_name,
      model_version,
      license_status,
      idempotency_key,
      status,
      created_by
    )
    values (
      v_survey.org_id,
      v_survey.id,
      v_video.id,
      p_pipeline_version,
      p_model_name,
      p_model_version,
      v_license_status,
      v_run_key,
      'en_cola',
      auth.uid()
    )
    on conflict (idempotency_key) do nothing
    returning * into v_run;

    if found then
      v_job_key := v_run.id::text || ':validate_video:0';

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
        v_video.id,
        'validate_video',
        0,
        0,
        v_video.duration_seconds,
        v_job_key,
        'queued',
        jsonb_build_object(
          'survey_id', v_survey.id,
          'chapter_index', v_video.chapter_index
        )
      )
      on conflict (idempotency_key) do nothing;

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
        v_survey.org_id,
        v_run.id,
        'video_recibido',
        'en_cola',
        'Procesamiento encolado desde la web',
        jsonb_build_object(
          'model_name', p_model_name,
          'model_version', p_model_version,
          'pipeline_version', p_pipeline_version
        ),
        auth.uid()
      );
    else
      select * into v_run
      from public.processing_runs
      where idempotency_key = v_run_key;
    end if;

    return next v_run;
  end loop;

  return;
end;
$$;

-- 3. Funciones de cola para el worker (FOR UPDATE SKIP LOCKED + leases + reintentos)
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
      and r.status not in ('cancelado', 'finalizado')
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
  where r.status not in ('cancelado', 'finalizado', 'error_recuperable')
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

create or replace function public.renew_job_lease(
  p_job_id uuid,
  p_worker_id text,
  p_lease_seconds integer default 60,
  p_progress_pct smallint default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated uuid;
begin
  update public.processing_jobs j
  set
    lease_expires_at = now() + make_interval(secs => greatest(1, p_lease_seconds)),
    progress_pct = coalesce(p_progress_pct, j.progress_pct),
    updated_at = now()
  from public.processing_runs r
  where j.id = p_job_id
    and j.run_id = r.id
    and j.status = 'running'
    and j.locked_by = p_worker_id
    and r.status <> 'cancelado'
  returning j.id into v_updated;

  return v_updated is not null;
end;
$$;

create or replace function public.complete_job(
  p_job_id uuid,
  p_worker_id text,
  p_next_jobs jsonb default '[]'::jsonb,
  p_run_status text default null,
  p_event_message text default null
)
returns public.processing_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.processing_jobs%rowtype;
  v_run public.processing_runs%rowtype;
  v_item jsonb;
  v_next_status text;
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
$$;

create or replace function public.fail_job(
  p_job_id uuid,
  p_worker_id text,
  p_error_message text,
  p_base_backoff_seconds integer default 30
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

  if v_job.attempts < v_job.max_attempts then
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

-- 4. Acciones de usuario desde la UI: cancelar, reintentar y reprocesar
create or replace function public.cancel_processing_run(
  p_run_id uuid,
  p_reason text default 'Cancelado por el usuario'
)
returns public.processing_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.processing_runs%rowtype;
  v_prev_status text;
begin
  select * into v_run
  from public.processing_runs
  where id = p_run_id
    and (auth.uid() is null or org_id in (select public.user_org_ids()))
  for update;

  if not found then
    raise exception 'Corrida no encontrada o sin permisos';
  end if;

  if v_run.status in ('finalizado', 'cancelado') then
    return v_run;
  end if;

  v_prev_status := v_run.status;

  update public.processing_runs
  set
    status = 'cancelado',
    completed_at = now()
  where id = v_run.id
  returning * into v_run;

  update public.processing_jobs
  set
    status = 'cancelled',
    locked_by = null,
    lease_expires_at = null,
    finished_at = now(),
    error_message = p_reason,
    updated_at = now()
  where run_id = v_run.id
    and status in ('queued', 'running');

  insert into public.processing_events (
    org_id,
    run_id,
    from_status,
    to_status,
    message,
    actor_id
  )
  values (
    v_run.org_id,
    v_run.id,
    v_prev_status,
    'cancelado',
    p_reason,
    auth.uid()
  );

  return v_run;
end;
$$;

create or replace function public.retry_processing_run(
  p_run_id uuid
)
returns public.processing_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.processing_runs%rowtype;
  v_requeued_count integer;
begin
  select * into v_run
  from public.processing_runs
  where id = p_run_id
    and (auth.uid() is null or org_id in (select public.user_org_ids()))
  for update;

  if not found then
    raise exception 'Corrida no encontrada o sin permisos';
  end if;

  if v_run.status <> 'error_recuperable' then
    raise exception 'Solo se pueden reintentar corridas en Error recuperable (actual: %)', v_run.status;
  end if;

  update public.processing_jobs
  set
    status = 'queued',
    attempts = 0,
    available_at = now(),
    locked_by = null,
    lease_expires_at = null,
    finished_at = null,
    error_message = null,
    progress_pct = 0,
    updated_at = now()
  where run_id = v_run.id
    and status = 'failed';

  get diagnostics v_requeued_count = row_count;

  if v_requeued_count = 0 then
    raise exception 'No hay trabajos fallidos para reintentar en la corrida %', v_run.id;
  end if;

  update public.processing_runs
  set
    status = 'en_cola',
    completed_at = null
  where id = v_run.id
  returning * into v_run;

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
    'error_recuperable',
    'en_cola',
    'Reintento manual solicitado sin duplicar tramos ya completados',
    jsonb_build_object('requeued_jobs', v_requeued_count),
    auth.uid()
  );

  return v_run;
end;
$$;

create or replace function public.reprocess_survey_video(
  p_video_id uuid,
  p_model_name text,
  p_model_version text,
  p_pipeline_version text default '1.0'
)
returns public.processing_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_video public.survey_videos%rowtype;
  v_run public.processing_runs%rowtype;
  v_run_key text;
  v_job_key text;
  v_license_status text;
begin
  select * into v_video
  from public.survey_videos
  where id = p_video_id
    and (auth.uid() is null or org_id in (select public.user_org_ids()));

  if not found then
    raise exception 'Video no encontrado o sin permisos';
  end if;

  if v_video.upload_status <> 'uploaded' then
    raise exception 'El video aún no terminó de subirse';
  end if;

  v_license_status := case
    when p_model_name = 'mock' then 'simulated'
    else 'internal_review'
  end;

  v_run_key := v_video.id::text || ':' || p_pipeline_version || ':' || p_model_name || ':' || p_model_version;

  insert into public.processing_runs (
    org_id,
    survey_id,
    video_id,
    pipeline_version,
    model_name,
    model_version,
    license_status,
    idempotency_key,
    status,
    created_by
  )
  values (
    v_video.org_id,
    v_video.survey_id,
    v_video.id,
    p_pipeline_version,
    p_model_name,
    p_model_version,
    v_license_status,
    v_run_key,
    'en_cola',
    auth.uid()
  )
  on conflict (idempotency_key) do nothing
  returning * into v_run;

  if found then
    v_job_key := v_run.id::text || ':validate_video:0';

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
      v_video.org_id,
      v_run.id,
      v_video.id,
      'validate_video',
      0,
      0,
      v_video.duration_seconds,
      v_job_key,
      'queued',
      jsonb_build_object(
        'survey_id', v_video.survey_id,
        'chapter_index', v_video.chapter_index,
        'reprocess', true
      )
    )
    on conflict (idempotency_key) do nothing;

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
      v_video.org_id,
      v_run.id,
      'video_recibido',
      'en_cola',
      'Reprocesamiento encolado con modelo ' || p_model_name || ' v' || p_model_version,
      jsonb_build_object(
        'model_name', p_model_name,
        'model_version', p_model_version,
        'pipeline_version', p_pipeline_version
      ),
      auth.uid()
    );
  else
    select * into v_run
    from public.processing_runs
    where idempotency_key = v_run_key;
  end if;

  return v_run;
end;
$$;

-- 5. Permisos mínimos (solo service_role opera la cola del worker)
revoke all on function public.reap_expired_jobs() from public, anon, authenticated;
grant execute on function public.reap_expired_jobs() to service_role;

revoke all on function public.claim_next_job(text, integer, text[]) from public, anon, authenticated;
grant execute on function public.claim_next_job(text, integer, text[]) to service_role;

revoke all on function public.renew_job_lease(uuid, text, integer, smallint) from public, anon, authenticated;
grant execute on function public.renew_job_lease(uuid, text, integer, smallint) to service_role;

revoke all on function public.complete_job(uuid, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.complete_job(uuid, text, jsonb, text, text) to service_role;

revoke all on function public.fail_job(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.fail_job(uuid, text, text, integer) to service_role;

revoke all on function public.cancel_processing_run(uuid, text) from public, anon;
grant execute on function public.cancel_processing_run(uuid, text) to authenticated, service_role;

revoke all on function public.retry_processing_run(uuid) from public, anon;
grant execute on function public.retry_processing_run(uuid) to authenticated, service_role;

revoke all on function public.reprocess_survey_video(uuid, text, text, text) from public, anon;
grant execute on function public.reprocess_survey_video(uuid, text, text, text) to authenticated, service_role;
