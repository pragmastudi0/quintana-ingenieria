-- Hito 1.1: Storage buckets/RLS para subida reanudable TUS, soporte GPX offset,
-- hardening de integridad multi-org en RLS y RPC atómica de inicio de procesamiento.

-- 1. Ajuste de desfase manual en segundos para sincronizar video (iPhone) y GPX
alter table public.surveys
  add column if not exists gps_time_offset_seconds numeric(8, 3) not null default 0;

-- 2. Hardening RLS: impedir referencias cruzadas a IDs padre de otra organización
drop policy if exists "surveys_insert_org" on public.surveys;
create policy "surveys_insert_org"
  on public.surveys for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.routes r
      where r.id = route_id and r.org_id = org_id
    )
  );

drop policy if exists "surveys_update_org" on public.surveys;
create policy "surveys_update_org"
  on public.surveys for update
  to authenticated
  using (org_id in (select public.user_org_ids()))
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.routes r
      where r.id = route_id and r.org_id = org_id
    )
  );

drop policy if exists "survey_videos_insert_org" on public.survey_videos;
create policy "survey_videos_insert_org"
  on public.survey_videos for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.surveys s
      where s.id = survey_id and s.org_id = org_id
    )
  );

drop policy if exists "survey_videos_update_org" on public.survey_videos;
create policy "survey_videos_update_org"
  on public.survey_videos for update
  to authenticated
  using (org_id in (select public.user_org_ids()))
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.surveys s
      where s.id = survey_id and s.org_id = org_id
    )
  );

drop policy if exists "processing_runs_insert_org" on public.processing_runs;
create policy "processing_runs_insert_org"
  on public.processing_runs for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.survey_videos v
      where v.id = video_id and v.survey_id = survey_id and v.org_id = org_id
    )
  );

drop policy if exists "observation_validations_insert_org" on public.observation_validations;
create policy "observation_validations_insert_org"
  on public.observation_validations for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and validated_by = auth.uid()
    and exists (
      select 1 from public.observations o
      where o.id = observation_id and o.org_id = org_id
    )
  );

-- 3. Buckets privados de Storage para videos originales y archivos GPX/NMEA
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'survey-videos',
  'survey-videos',
  false,
  10737418240, -- 10 GiB
  array['video/mp4', 'video/quicktime', 'application/octet-stream']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'survey-gps',
  'survey-gps',
  false,
  52428800, -- 50 MiB
  array['application/gpx+xml', 'application/xml', 'text/xml', 'text/plain', 'application/octet-stream']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Helper seguro para validar el primer segmento de ruta ({org_id}/...) en Storage
create or replace function public.storage_object_org_id(object_name text)
returns uuid
language plpgsql
immutable
as $$
declare
  first_segment text;
begin
  first_segment := (storage.foldername(object_name))[1];
  if first_segment ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return first_segment::uuid;
  end if;
  return null;
end;
$$;

grant execute on function public.storage_object_org_id(text) to authenticated, service_role;

-- Políticas de Storage por organización (SELECT/INSERT/UPDATE para TUS reanudable, SIN DELETE)
drop policy if exists "survey_storage_select_org" on storage.objects;
create policy "survey_storage_select_org"
  on storage.objects for select
  to authenticated
  using (
    bucket_id in ('survey-videos', 'survey-gps')
    and public.storage_object_org_id(name) in (select public.user_org_ids())
  );

drop policy if exists "survey_storage_insert_org" on storage.objects;
create policy "survey_storage_insert_org"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id in ('survey-videos', 'survey-gps')
    and public.storage_object_org_id(name) in (select public.user_org_ids())
  );

drop policy if exists "survey_storage_update_org" on storage.objects;
create policy "survey_storage_update_org"
  on storage.objects for update
  to authenticated
  using (
    bucket_id in ('survey-videos', 'survey-gps')
    and public.storage_object_org_id(name) in (select public.user_org_ids())
  )
  with check (
    bucket_id in ('survey-videos', 'survey-gps')
    and public.storage_object_org_id(name) in (select public.user_org_ids())
  );

-- 4. RPC atómica e idempotente para iniciar procesamiento de un relevamiento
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
      v_job_key := v_run.id::text || ':process_video:0';

      insert into public.processing_jobs (
        org_id,
        run_id,
        video_id,
        job_type,
        segment_index,
        idempotency_key,
        status,
        payload
      )
      values (
        v_survey.org_id,
        v_run.id,
        v_video.id,
        'process_video',
        0,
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

grant execute on function public.start_survey_processing(uuid, text, text, text) to authenticated, service_role;
