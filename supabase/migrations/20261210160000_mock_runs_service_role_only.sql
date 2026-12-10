-- Corridas simuladas (mock) solo por service_role o una conexión directa del backend
-- (tests y scripts). Decisión del usuario del 2026-12-10, al cerrar la auditoría: no se
-- eliminan, pero ningún usuario autenticado puede crearlas, ni por la API ni por la base.

-- Sesión de backend confiable: service_role (PostgREST con la service key) o una conexión
-- directa sin rol de usuario (worker, scripts, tests como postgres). current_setting('role')
-- conserva el SET ROLE de la sesión aun dentro de funciones SECURITY DEFINER.
create function public.is_trusted_backend_session()
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(current_setting('role', true), 'none') = 'service_role'
      or (
        coalesce(current_setting('role', true), 'none') not in ('authenticated', 'anon')
        and coalesce(auth.role(), '') not in ('authenticated', 'anon')
      );
$$;

revoke all on function public.is_trusted_backend_session() from public, anon;
grant execute on function public.is_trusted_backend_session() to authenticated, service_role;

create function public.guard_simulated_runs()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (new.model_name = 'mock' or new.license_status = 'simulated')
     and not public.is_trusted_backend_session() then
    raise exception 'Las corridas simuladas (mock) solo las crea service_role (tests y scripts); un usuario autenticado no puede crearlas';
  end if;
  return new;
end;
$$;

create trigger trg_processing_runs_guard_simulated
before insert or update of model_name, license_status on public.processing_runs
for each row execute function public.guard_simulated_runs();

-- start_survey_processing: el modelo por defecto pasa a ser el real (antes era 'mock'), y
-- service_role puede llamarla sin un usuario (scripts).
drop function public.start_survey_processing(uuid, text, text, text);

CREATE FUNCTION public.start_survey_processing(p_survey_id uuid, p_model_name text DEFAULT 'rfdetr-small-rdd2022'::text, p_model_version text DEFAULT '0.1.0-rdd2022'::text, p_pipeline_version text DEFAULT '1.0'::text)
 RETURNS SETOF processing_runs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if auth.uid() is null and not public.is_trusted_backend_session() then
    raise exception 'Debés iniciar sesión para iniciar el procesamiento';
  end if;

  select *
  into v_survey
  from public.surveys
  where id = p_survey_id
    and (
      (auth.uid() is null and public.is_trusted_backend_session())
      or public.user_has_role(org_id, array['admin','validator','operator'])
    );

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
$function$;

revoke all on function public.start_survey_processing(uuid, text, text, text) from public, anon;
grant execute on function public.start_survey_processing(uuid, text, text, text) to authenticated, service_role;
