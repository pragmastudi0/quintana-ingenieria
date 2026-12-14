-- Video rotulado a pedido (pantalla del operador, 2026-12-10).
-- Antes, validate_video encolaba siempre render_labeled_video. Ahora el operador lo pide con
-- request_labeled_video cuando la corrida ya terminó de analizar (revisión o finalizada).

create function public.request_labeled_video(p_run_id uuid)
returns public.processing_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.processing_runs%rowtype;
  v_video public.survey_videos%rowtype;
  v_job public.processing_jobs%rowtype;
  v_key text;
begin
  select * into v_run
  from public.processing_runs
  where id = p_run_id
    and (auth.uid() is null or org_id in (select public.user_org_ids()))
  for update;

  if not found then
    raise exception 'Corrida no encontrada o sin permisos';
  end if;

  if auth.uid() is not null
     and not public.user_has_role(v_run.org_id, array['admin', 'validator', 'operator']) then
    raise exception 'No tenés permiso para generar el video rotulado';
  end if;

  if v_run.status not in ('revision_pendiente', 'finalizado') then
    raise exception 'La corrida todavía no terminó de analizarse';
  end if;

  if exists (
    select 1 from public.video_derivatives d
    where d.run_id = v_run.id and d.derivative_type = 'labeled_1080p_h264'
  ) then
    raise exception 'El video rotulado de esta corrida ya está generado';
  end if;

  select * into v_video from public.survey_videos where id = v_run.video_id;
  v_key := v_run.id::text || ':render_labeled_video:0';

  insert into public.processing_jobs (
    org_id, run_id, video_id, job_type, segment_index,
    segment_start_seconds, segment_end_seconds, idempotency_key, status, payload
  )
  values (
    v_run.org_id, v_run.id, v_run.video_id, 'render_labeled_video', 0,
    0, v_video.duration_seconds, v_key, 'queued',
    jsonb_build_object('requested_by', auth.uid())
  )
  on conflict (idempotency_key) do nothing
  returning * into v_job;

  if not found then
    -- Ya estaba pedido: si el intento anterior falló o se canceló, vuelve a la cola.
    update public.processing_jobs
    set status = 'queued',
        attempts = 0,
        error_message = null,
        locked_by = null,
        lease_expires_at = null,
        finished_at = null,
        available_at = now(),
        updated_at = now()
    where idempotency_key = v_key
      and status in ('failed', 'cancelled')
    returning * into v_job;

    if not found then
      select * into v_job from public.processing_jobs where idempotency_key = v_key;
    end if;
  end if;

  return v_job;
end;
$$;

revoke all on function public.request_labeled_video(uuid) from public, anon;
grant execute on function public.request_labeled_video(uuid) to authenticated, service_role;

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
      -- Video rotulado a pedido: se pide después de terminar el análisis.
      or (j.job_type = 'render_labeled_video' and r.status = 'finalizado')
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
