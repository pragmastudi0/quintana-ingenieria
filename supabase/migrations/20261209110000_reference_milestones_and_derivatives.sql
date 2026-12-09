-- Progresiva por mojones de referencia + tabla de derivados + versionado inmutable

-- 1. Calibraciones versionadas por relevamiento
create table if not exists public.survey_chainage_calibrations (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  video_id uuid references public.survey_videos(id) on delete restrict,
  version integer not null check (version >= 1),
  is_active boolean not null default true,
  direction text not null check (direction in ('ascendente', 'descendente')),
  calibration_mode text not null check (calibration_mode in ('single_milestone', 'two_milestones')),
  correction_factor numeric(10, 6) not null default 1.0 check (correction_factor > 0),
  gps_time_offset_seconds numeric(10, 3) not null default 0.0,
  suggested_offset_seconds numeric(10, 3),
  sync_assumed_start boolean not null default false,
  factor_tolerance numeric(6, 4) not null default 0.05 check (factor_tolerance > 0),
  route_diff_threshold_m numeric(8, 2) not null default 50.0 check (route_diff_threshold_m > 0),
  warnings jsonb not null default '[]'::jsonb,
  route_comparison jsonb,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (survey_id, version)
);

create unique index if not exists idx_survey_chainage_calibrations_active
  on public.survey_chainage_calibrations(survey_id)
  where is_active = true;

create index if not exists idx_survey_chainage_calibrations_survey
  on public.survey_chainage_calibrations(survey_id, version desc);

create or replace function public.enforce_calibration_version_immutability()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'survey_chainage_calibrations es histórico y no puede eliminarse';
  end if;
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.survey_id <> old.survey_id
     or new.version <> old.version
     or new.direction <> old.direction
     or new.calibration_mode <> old.calibration_mode
     or new.created_at <> old.created_at then
    raise exception 'Los metadatos de calibración versionada son inmutables; creá una nueva versión';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_survey_chainage_calibrations_immutable on public.survey_chainage_calibrations;
create trigger trg_survey_chainage_calibrations_immutable
  before update or delete on public.survey_chainage_calibrations
  for each row execute function public.enforce_calibration_version_immutability();

-- 2. Mojones de referencia (append-only)
create table if not exists public.survey_reference_milestones (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  calibration_id uuid not null references public.survey_chainage_calibrations(id) on delete restrict,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  slot text not null check (slot in ('A', 'B')),
  km numeric(8, 3) not null,
  method text not null check (method in ('video_time', 'coordinate')),
  video_time_seconds numeric(12, 3),
  ahead_offset_meters numeric(8, 2) not null default 0.0,
  geom extensions.geometry(Point, 4326),
  track_distance_m numeric(12, 3),
  snapshot_storage_path text,
  snapshot_sha256 text,
  created_at timestamptz not null default now(),
  unique (calibration_id, slot)
);

create index if not exists idx_survey_reference_milestones_cal
  on public.survey_reference_milestones(calibration_id, slot);

drop trigger if exists trg_survey_reference_milestones_immutable on public.survey_reference_milestones;
create trigger trg_survey_reference_milestones_immutable
  before update or delete on public.survey_reference_milestones
  for each row execute function public.prevent_append_only_mutation();

-- 3. Versionado de progresivas por fotograma (append-only; no modifica observations)
create table if not exists public.frame_chainage_versions (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  calibration_id uuid not null references public.survey_chainage_calibrations(id) on delete restrict,
  frame_id uuid not null references public.video_frames(id) on delete cascade,
  chainage_km numeric(8, 3),
  position_confidence text not null default 'none' check (position_confidence in ('B', 'C', 'none')),
  is_extrapolated boolean not null default false,
  created_at timestamptz not null default now(),
  unique (calibration_id, frame_id)
);

create index if not exists idx_frame_chainage_versions_frame
  on public.frame_chainage_versions(frame_id, calibration_id);

drop trigger if exists trg_frame_chainage_versions_immutable on public.frame_chainage_versions;
create trigger trg_frame_chainage_versions_immutable
  before update or delete on public.frame_chainage_versions
  for each row execute function public.prevent_append_only_mutation();

-- 4. Registro inmutable de videos derivados (el original no se modifica ni se borra)
create table if not exists public.video_derivatives (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  run_id uuid not null references public.processing_runs(id) on delete cascade,
  source_video_id uuid not null references public.survey_videos(id) on delete restrict,
  source_sha256 text not null,
  calibration_id uuid references public.survey_chainage_calibrations(id),
  derivative_type text not null default 'labeled_1080p_h264',
  storage_bucket text not null default 'survey-derivatives',
  storage_path text not null,
  sha256 text not null,
  file_size_bytes bigint not null check (file_size_bytes > 0),
  width integer,
  height integer,
  duration_seconds numeric(12, 3),
  crf integer,
  encoding_ms integer,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (run_id, derivative_type)
);

create index if not exists idx_video_derivatives_survey
  on public.video_derivatives(survey_id, created_at desc);

drop trigger if exists trg_video_derivatives_immutable on public.video_derivatives;
create trigger trg_video_derivatives_immutable
  before update or delete on public.video_derivatives
  for each row execute function public.prevent_append_only_mutation();

-- 5. Bucket privado 'survey-derivatives' y permiso de subida de capturas de mojón en 'survey-frames'
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'survey-derivatives',
  'survey-derivatives',
  false,
  10737418240, -- 10 GiB
  array['video/mp4', 'video/quicktime']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "survey_derivatives_select_org" on storage.objects;
create policy "survey_derivatives_select_org"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'survey-derivatives'
    and public.storage_object_org_id(name) in (select public.user_org_ids())
  );

drop policy if exists "survey_frames_insert_org" on storage.objects;
create policy "survey_frames_insert_org"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'survey-frames'
    and public.storage_object_org_id(name) in (select public.user_org_ids())
  );

-- 6. RLS multi-organización sobre las 4 tablas nuevas (client_reader queda excluido vía user_org_ids)
alter table public.survey_chainage_calibrations enable row level security;
alter table public.survey_reference_milestones enable row level security;
alter table public.frame_chainage_versions enable row level security;
alter table public.video_derivatives enable row level security;

drop policy if exists "calibrations_select_org" on public.survey_chainage_calibrations;
create policy "calibrations_select_org"
  on public.survey_chainage_calibrations for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "ref_milestones_select_org" on public.survey_reference_milestones;
create policy "ref_milestones_select_org"
  on public.survey_reference_milestones for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "frame_chainage_versions_select_org" on public.frame_chainage_versions;
create policy "frame_chainage_versions_select_org"
  on public.frame_chainage_versions for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "video_derivatives_select_org" on public.video_derivatives;
create policy "video_derivatives_select_org"
  on public.video_derivatives for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

grant select on
  public.survey_chainage_calibrations,
  public.survey_reference_milestones,
  public.frame_chainage_versions,
  public.video_derivatives
to authenticated;

grant all on
  public.survey_chainage_calibrations,
  public.survey_reference_milestones,
  public.frame_chainage_versions,
  public.video_derivatives
to service_role;

-- 7. RPC versionado save_survey_chainage_calibration
create or replace function public.save_survey_chainage_calibration(
  p_survey_id uuid,
  p_direction text,
  p_milestones jsonb,
  p_correction_factor numeric default 1.0,
  p_gps_time_offset_seconds numeric default null,
  p_suggested_offset_seconds numeric default null,
  p_sync_assumed_start boolean default false,
  p_factor_tolerance numeric default 0.05,
  p_route_diff_threshold_m numeric default 50.0,
  p_warnings jsonb default '[]'::jsonb,
  p_route_comparison jsonb default null,
  p_video_id uuid default null,
  p_enqueue_recalculate boolean default true
)
returns public.survey_chainage_calibrations
language plpgsql
security definer
set search_path = public, extensions
as $$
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
    and org_id in (select public.user_org_ids());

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
$$;

revoke all on function public.save_survey_chainage_calibration(
  uuid, text, jsonb, numeric, numeric, numeric, boolean, numeric, numeric, jsonb, jsonb, uuid, boolean
) from public, anon;

grant execute on function public.save_survey_chainage_calibration(
  uuid, text, jsonb, numeric, numeric, numeric, boolean, numeric, numeric, jsonb, jsonb, uuid, boolean
) to authenticated, service_role;

-- 8. Actualizar observations_map_view para exponer la progresiva de la calibración activa sin mutar observations
create or replace view public.observations_map_view
with (security_invoker = true) as
select
  ows.id,
  ows.org_id,
  ows.survey_id,
  ows.video_id,
  ows.run_id,
  ows.frame_id,
  ows.detection_index,
  ows.indicator_group,
  ows.class_code,
  ic.label_es as class_label,
  ows.proposed_severity,
  ows.confidence,
  ows.bbox,
  ows.metrics,
  coalesce(fcv.chainage_km, ows.chainage_km)::numeric(8, 3) as chainage_km,
  ows.chainage_is_estimated,
  coalesce(fcv.position_confidence, ows.position_confidence) as position_confidence,
  ows.observed_at,
  ows.model_name,
  ows.model_version,
  ows.created_at,
  ows.is_simulated,
  ows.license_status,
  ows.validation_status,
  ows.effective_class_code,
  ic_eff.label_es as effective_class_label,
  ows.effective_severity,
  ows.technical_note,
  ows.validated_by,
  ows.validated_at,
  vf.storage_path as frame_storage_path,
  vf.width as frame_width,
  vf.height as frame_height,
  vf.timestamp_ms,
  vf.survey_timestamp_ms,
  extensions.ST_Y(ows.geom) as lat,
  extensions.ST_X(ows.geom) as lon
from public.observations_with_status ows
join public.indicator_classes ic on ic.code = ows.class_code
join public.indicator_classes ic_eff on ic_eff.code = ows.effective_class_code
join public.video_frames vf on vf.id = ows.frame_id
left join public.survey_chainage_calibrations scc
  on scc.survey_id = ows.survey_id and scc.is_active = true
left join public.frame_chainage_versions fcv
  on fcv.calibration_id = scc.id and fcv.frame_id = ows.frame_id;

grant select on public.observations_map_view to authenticated, service_role;

-- 9. Extender verify_evidence_hash para soportar video_derivatives manteniendo privacidad estricta (5 claves)
create or replace function public.verify_evidence_hash(p_sha256 text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_clean text;
  v_report_emitted_at timestamptz;
  v_report_version integer;
  v_video_recorded_at timestamptz;
  v_frame_recorded_at timestamptz;
  v_deriv_created_at timestamptz;
begin
  v_clean := lower(btrim(coalesce(p_sha256, '')));
  if v_clean !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object(
      'found', false,
      'sha256', v_clean,
      'error', 'Formato inválido: se espera SHA-256 hexadecimal de 64 caracteres'
    );
  end if;

  select r.emitted_at, r.version_number
  into v_report_emitted_at, v_report_version
  from public.reports r
  where r.status = 'emitido'
    and lower(r.pdf_sha256) = v_clean
  order by r.emitted_at desc
  limit 1;

  if found then
    return jsonb_build_object(
      'found', true,
      'sha256', v_clean,
      'entity_type', 'informe_emitido',
      'recorded_at', v_report_emitted_at,
      'version_number', v_report_version
    );
  end if;

  select coalesce(sv.recorded_at, sv.created_at)
  into v_video_recorded_at
  from public.survey_videos sv
  where lower(sv.sha256) = v_clean
  order by sv.created_at asc
  limit 1;

  if found then
    return jsonb_build_object(
      'found', true,
      'sha256', v_clean,
      'entity_type', 'video_original',
      'recorded_at', v_video_recorded_at,
      'version_number', null
    );
  end if;

  select coalesce(vf.captured_at, vf.created_at)
  into v_frame_recorded_at
  from public.video_frames vf
  where lower(vf.sha256) = v_clean
  order by vf.is_uploaded_evidence desc, vf.created_at asc
  limit 1;

  if found then
    return jsonb_build_object(
      'found', true,
      'sha256', v_clean,
      'entity_type', 'fotograma_evidencia',
      'recorded_at', v_frame_recorded_at,
      'version_number', null
    );
  end if;

  select vd.created_at
  into v_deriv_created_at
  from public.video_derivatives vd
  where lower(vd.sha256) = v_clean
  order by vd.created_at asc
  limit 1;

  if found then
    return jsonb_build_object(
      'found', true,
      'sha256', v_clean,
      'entity_type', 'video_derivado',
      'recorded_at', v_deriv_created_at,
      'version_number', null
    );
  end if;

  return jsonb_build_object(
    'found', false,
    'sha256', v_clean,
    'entity_type', null,
    'recorded_at', null,
    'version_number', null
  );
end;
$$;

grant usage on schema public to anon;
revoke all on function public.verify_evidence_hash(text) from public;
grant execute on function public.verify_evidence_hash(text) to anon, authenticated, service_role;
