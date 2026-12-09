-- Etapa 1 — Esquema inicial con PostGIS, RLS multi-organización e inmutabilidad.

create extension if not exists pgcrypto with schema extensions;
create extension if not exists postgis with schema extensions;

-- ---------------------------------------------------------------------------
-- 1. Organizaciones y membresías (aislamiento multi-tenant)
-- ---------------------------------------------------------------------------

create table public.organizations (
  id uuid primary key default extensions.gen_random_uuid(),
  name text not null,
  slug text not null unique,
  created_at timestamptz not null default now()
);

create table public.organization_members (
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'operator' check (role in ('admin', 'validator', 'operator', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

create or replace function public.user_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select org_id
  from public.organization_members
  where user_id = auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- 2. Rutas, relevamientos y videos (con soporte para capítulos GoPro + GPX)
-- ---------------------------------------------------------------------------

create table public.routes (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  code text not null,
  name text not null,
  axis_geom extensions.geometry(LineString, 4326),
  created_at timestamptz not null default now(),
  unique (org_id, code)
);

create table public.surveys (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  route_id uuid not null references public.routes(id) on delete restrict,
  km_from numeric(8, 3),
  km_to numeric(8, 3),
  direction text not null check (direction in ('ascendente', 'descendente')),
  survey_date date not null,
  camera_model text,
  gps_source text not null default 'none' check (gps_source in ('gpmf', 'gpx', 'nmea', 'none')),
  external_gps_path text,
  track_geom extensions.geometry(LineString, 4326),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.survey_videos (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete restrict,
  chapter_index integer not null default 1 check (chapter_index >= 1),
  recording_group_id text,
  time_offset_seconds numeric(12, 3) not null default 0 check (time_offset_seconds >= 0),
  storage_bucket text not null default 'survey-videos',
  storage_path text not null,
  original_filename text not null,
  file_size_bytes bigint not null check (file_size_bytes > 0),
  mime_type text,
  sha256 text,
  duration_seconds numeric(12, 3),
  width integer,
  height integer,
  fps numeric(8, 3),
  codec text,
  has_embedded_gps boolean,
  track_geom extensions.geometry(LineString, 4326),
  upload_status text not null default 'uploading' check (upload_status in ('uploading', 'uploaded', 'failed')),
  uploaded_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (survey_id, chapter_index)
);

-- ---------------------------------------------------------------------------
-- 3. Catálogo extensible de indicadores
-- ---------------------------------------------------------------------------

create table public.indicator_classes (
  code text primary key,
  indicator_group text not null,
  label_es text not null,
  is_active boolean not null default true
);

insert into public.indicator_classes (code, indicator_group, label_es) values
  ('fisura_longitudinal', 'fisuras', 'Fisura longitudinal'),
  ('fisura_transversal', 'fisuras', 'Fisura transversal'),
  ('piel_de_cocodrilo', 'fisuras', 'Piel de cocodrilo'),
  ('bache', 'baches', 'Bache'),
  ('parche', 'baches', 'Parche o reparación'),
  ('demarcacion_desgaste', 'demarcacion', 'Estado visual de demarcación')
on conflict (code) do nothing;

-- ---------------------------------------------------------------------------
-- 4. Corridas, cola transaccional e historial de procesamiento
-- ---------------------------------------------------------------------------

create table public.processing_runs (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  video_id uuid not null references public.survey_videos(id) on delete restrict,
  pipeline_version text not null,
  model_name text not null,
  model_version text not null,
  is_simulated boolean generated always as (model_name = 'mock') stored,
  license_status text not null default 'verified' check (license_status in ('simulated', 'internal_review', 'verified')),
  idempotency_key text not null unique,
  status text not null default 'video_recibido' check (
    status in (
      'video_recibido',
      'archivo_validado',
      'en_cola',
      'procesando',
      'analisis_geoespacial',
      'revision_pendiente',
      'finalizado',
      'error_recuperable',
      'cancelado'
    )
  ),
  frames_extracted integer not null default 0,
  frames_discarded integer not null default 0,
  detections_count integer not null default 0,
  processing_ms_total bigint,
  avg_ms_per_frame numeric(10, 2),
  started_at timestamptz,
  completed_at timestamptz,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint chk_mock_license_status check (model_name <> 'mock' or license_status = 'simulated')
);

create table public.processing_jobs (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  run_id uuid not null references public.processing_runs(id) on delete cascade,
  video_id uuid not null references public.survey_videos(id) on delete restrict,
  job_type text not null,
  segment_index integer not null default 0,
  idempotency_key text not null unique,
  status text not null default 'queued' check (status in ('queued', 'running', 'completed', 'failed', 'cancelled')),
  attempts integer not null default 0,
  max_attempts integer not null default 3,
  available_at timestamptz not null default now(),
  locked_by text,
  lease_expires_at timestamptz,
  progress_pct smallint not null default 0 check (progress_pct between 0 and 100),
  error_message text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.processing_events (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  run_id uuid not null references public.processing_runs(id) on delete cascade,
  job_id uuid references public.processing_jobs(id) on delete set null,
  from_status text,
  to_status text not null,
  message text,
  metadata jsonb not null default '{}'::jsonb,
  actor_id uuid references auth.users(id),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 5. Fotogramas de evidencia, observaciones de IA y validaciones humanas
-- ---------------------------------------------------------------------------

create table public.video_frames (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  video_id uuid not null references public.survey_videos(id) on delete restrict,
  run_id uuid not null references public.processing_runs(id) on delete cascade,
  frame_index integer not null,
  timestamp_ms integer not null,
  survey_timestamp_ms integer not null,
  storage_path text not null,
  sha256 text not null,
  width integer,
  height integer,
  geom extensions.geometry(Point, 4326),
  speed_kmh numeric(6, 2),
  heading_deg numeric(6, 2),
  chainage_km numeric(8, 3),
  chainage_is_estimated boolean not null default true,
  position_confidence text not null default 'none' check (position_confidence in ('A', 'B', 'C', 'none')),
  blur_score numeric(12, 4),
  brightness_mean numeric(8, 4),
  captured_at timestamptz,
  created_at timestamptz not null default now(),
  unique (run_id, frame_index)
);

create table public.observations (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  video_id uuid not null references public.survey_videos(id) on delete restrict,
  run_id uuid not null references public.processing_runs(id) on delete cascade,
  frame_id uuid not null references public.video_frames(id) on delete restrict,
  detection_index integer not null default 0,
  indicator_group text not null,
  class_code text not null references public.indicator_classes(code),
  proposed_severity text check (proposed_severity in ('baja', 'media', 'alta')),
  confidence numeric(5, 4) not null check (confidence >= 0 and confidence <= 1),
  bbox jsonb not null,
  metrics jsonb not null default '{}'::jsonb,
  geom extensions.geometry(Point, 4326),
  chainage_km numeric(8, 3),
  chainage_is_estimated boolean not null default true,
  position_confidence text not null default 'none' check (position_confidence in ('A', 'B', 'C', 'none')),
  observed_at timestamptz,
  model_name text not null,
  model_version text not null,
  created_at timestamptz not null default now(),
  unique (run_id, frame_id, detection_index)
);

create table public.observation_validations (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  observation_id uuid not null references public.observations(id) on delete restrict,
  decision text not null check (decision in ('confirmado', 'corregido', 'rechazado')),
  validated_class_code text references public.indicator_classes(code),
  validated_severity text check (validated_severity in ('baja', 'media', 'alta')),
  technical_note text,
  validated_by uuid not null references auth.users(id),
  validated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 6. Triggers de inmutabilidad (evidencia original y trazabilidad)
-- ---------------------------------------------------------------------------

create or replace function public.prevent_survey_video_mutation()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'survey_videos es inmutable: no se permite eliminar videos originales';
  end if;

  if new.storage_bucket <> old.storage_bucket
     or new.storage_path <> old.storage_path
     or new.original_filename <> old.original_filename
     or new.file_size_bytes <> old.file_size_bytes then
    raise exception 'survey_videos es inmutable: no se pueden alterar los metadatos del archivo original';
  end if;

  if old.sha256 is not null and new.sha256 is distinct from old.sha256 then
    raise exception 'survey_videos es inmutable: no se puede modificar sha256 una vez registrado';
  end if;

  return new;
end;
$$;

create trigger trg_survey_videos_immutable
before update or delete on public.survey_videos
for each row execute function public.prevent_survey_video_mutation();

create or replace function public.prevent_append_only_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'La tabla % es de solo inserción (inmutable): operación % denegada', tg_table_name, tg_op;
end;
$$;

create trigger trg_observations_immutable
before update or delete on public.observations
for each row execute function public.prevent_append_only_mutation();

create trigger trg_observation_validations_immutable
before update or delete on public.observation_validations
for each row execute function public.prevent_append_only_mutation();

create trigger trg_processing_events_immutable
before update or delete on public.processing_events
for each row execute function public.prevent_append_only_mutation();

-- ---------------------------------------------------------------------------
-- 7. Vista consolidada de observaciones (IA vs Validado profesional)
-- ---------------------------------------------------------------------------

create or replace view public.observations_with_status
with (security_invoker = true) as
select
  o.id,
  o.org_id,
  o.survey_id,
  o.video_id,
  o.run_id,
  o.frame_id,
  o.detection_index,
  o.indicator_group,
  o.class_code,
  o.proposed_severity,
  o.confidence,
  o.bbox,
  o.metrics,
  o.geom,
  o.chainage_km,
  o.chainage_is_estimated,
  o.position_confidence,
  o.observed_at,
  o.model_name,
  o.model_version,
  o.created_at,
  r.is_simulated,
  r.license_status,
  coalesce(v.decision, 'detectado_por_ia') as validation_status,
  coalesce(v.validated_class_code, o.class_code) as effective_class_code,
  coalesce(v.validated_severity, o.proposed_severity) as effective_severity,
  v.technical_note,
  v.validated_by,
  v.validated_at
from public.observations o
join public.processing_runs r on r.id = o.run_id
left join lateral (
  select
    ov.decision,
    ov.validated_class_code,
    ov.validated_severity,
    ov.technical_note,
    ov.validated_by,
    ov.validated_at
  from public.observation_validations ov
  where ov.observation_id = o.id
  order by ov.validated_at desc
  limit 1
) v on true;

-- ---------------------------------------------------------------------------
-- 8. Índices espaciales y operativos
-- ---------------------------------------------------------------------------

create index idx_routes_org on public.routes(org_id);
create index idx_routes_axis_geom on public.routes using gist (axis_geom);

create index idx_surveys_org on public.surveys(org_id);
create index idx_surveys_route on public.surveys(route_id);
create index idx_surveys_track_geom on public.surveys using gist (track_geom);

create index idx_survey_videos_survey on public.survey_videos(survey_id, chapter_index);
create index idx_survey_videos_org on public.survey_videos(org_id);
create index idx_survey_videos_track_geom on public.survey_videos using gist (track_geom);

create index idx_processing_runs_video on public.processing_runs(video_id, created_at desc);
create index idx_processing_runs_org on public.processing_runs(org_id);

create index idx_processing_jobs_queue on public.processing_jobs(status, available_at);
create index idx_processing_jobs_run on public.processing_jobs(run_id);

create index idx_processing_events_run on public.processing_events(run_id, created_at);

create index idx_video_frames_run on public.video_frames(run_id, frame_index);
create index idx_video_frames_geom on public.video_frames using gist (geom);

create index idx_observations_run on public.observations(run_id);
create index idx_observations_survey on public.observations(survey_id);
create index idx_observations_geom on public.observations using gist (geom);

create index idx_observation_validations_obs on public.observation_validations(observation_id, validated_at desc);

-- ---------------------------------------------------------------------------
-- 9. Row Level Security (RLS) en todas las tablas
-- ---------------------------------------------------------------------------

alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.routes enable row level security;
alter table public.surveys enable row level security;
alter table public.survey_videos enable row level security;
alter table public.indicator_classes enable row level security;
alter table public.processing_runs enable row level security;
alter table public.processing_jobs enable row level security;
alter table public.processing_events enable row level security;
alter table public.video_frames enable row level security;
alter table public.observations enable row level security;
alter table public.observation_validations enable row level security;

create policy "organizations_select_member"
  on public.organizations for select
  to authenticated
  using (id in (select public.user_org_ids()));

create policy "organization_members_select_own_org"
  on public.organization_members for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

create policy "routes_select_org"
  on public.routes for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

create policy "routes_insert_org"
  on public.routes for insert
  to authenticated
  with check (org_id in (select public.user_org_ids()));

create policy "routes_update_org"
  on public.routes for update
  to authenticated
  using (org_id in (select public.user_org_ids()))
  with check (org_id in (select public.user_org_ids()));

create policy "surveys_select_org"
  on public.surveys for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

create policy "surveys_insert_org"
  on public.surveys for insert
  to authenticated
  with check (org_id in (select public.user_org_ids()));

create policy "surveys_update_org"
  on public.surveys for update
  to authenticated
  using (org_id in (select public.user_org_ids()))
  with check (org_id in (select public.user_org_ids()));

create policy "survey_videos_select_org"
  on public.survey_videos for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

create policy "survey_videos_insert_org"
  on public.survey_videos for insert
  to authenticated
  with check (org_id in (select public.user_org_ids()));

create policy "survey_videos_update_org"
  on public.survey_videos for update
  to authenticated
  using (org_id in (select public.user_org_ids()))
  with check (org_id in (select public.user_org_ids()));

create policy "indicator_classes_select_authenticated"
  on public.indicator_classes for select
  to authenticated
  using (true);

create policy "processing_runs_select_org"
  on public.processing_runs for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

create policy "processing_runs_insert_org"
  on public.processing_runs for insert
  to authenticated
  with check (org_id in (select public.user_org_ids()));

create policy "processing_jobs_select_org"
  on public.processing_jobs for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

create policy "processing_events_select_org"
  on public.processing_events for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

create policy "video_frames_select_org"
  on public.video_frames for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

create policy "observations_select_org"
  on public.observations for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

create policy "observation_validations_select_org"
  on public.observation_validations for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

create policy "observation_validations_insert_org"
  on public.observation_validations for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and validated_by = auth.uid()
  );

-- ---------------------------------------------------------------------------
-- 10. Permisos explícitos para roles de Supabase (PostgREST)
-- ---------------------------------------------------------------------------

grant usage on schema public to authenticated, service_role;
grant execute on function public.user_org_ids() to authenticated, service_role;

grant select on
  public.organizations,
  public.organization_members,
  public.indicator_classes,
  public.processing_jobs,
  public.processing_events,
  public.video_frames,
  public.observations,
  public.observations_with_status
to authenticated;

grant select, insert, update on
  public.routes,
  public.surveys,
  public.survey_videos
to authenticated;

grant select, insert on
  public.processing_runs,
  public.observation_validations
to authenticated;

grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant all on all routines in schema public to service_role;
