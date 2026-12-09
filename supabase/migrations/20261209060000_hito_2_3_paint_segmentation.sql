-- Hito 2.3: Segmentación de pintura (máscaras comprimidas, continuidad visible estimada y agregación por tramo).

create table if not exists public.frame_paint_metrics (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  video_id uuid not null references public.survey_videos(id) on delete restrict,
  run_id uuid not null references public.processing_runs(id) on delete cascade,
  frame_id uuid not null references public.video_frames(id) on delete cascade,
  mask_width integer not null check (mask_width > 0),
  mask_height integer not null check (mask_height > 0),
  mask_zlib bytea not null,
  mask_sha256 text not null,
  edge_line_continuity_pct numeric(5, 2) not null check (edge_line_continuity_pct between 0 and 100),
  center_line_continuity_pct numeric(5, 2) not null check (center_line_continuity_pct between 0 and 100),
  other_marking_continuity_pct numeric(5, 2) not null check (other_marking_continuity_pct between 0 and 100),
  estimation_note text not null default 'Continuidad visible estimada (análisis visual; no mide retrorreflexión)',
  is_simulated boolean not null default true,
  model_name text not null,
  model_version text not null,
  license_status text not null check (license_status in ('simulated', 'internal_review', 'verified')),
  created_at timestamptz not null default now(),
  unique (run_id, frame_id)
);

create index if not exists idx_frame_paint_metrics_run
  on public.frame_paint_metrics(run_id, frame_id);

create table if not exists public.paint_segment_aggregates (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  route_id uuid not null references public.routes(id) on delete restrict,
  run_id uuid not null references public.processing_runs(id) on delete cascade,
  direction text not null check (direction in ('ascendente', 'descendente')),
  segment_km_start numeric(8, 3) not null,
  segment_km_end numeric(8, 3) not null,
  segment_length_m integer not null default 100 check (segment_length_m > 0),
  marking_type text not null check (marking_type in ('borde', 'eje', 'otras')),
  avg_visible_continuity_pct numeric(5, 2) not null check (avg_visible_continuity_pct between 0 and 100),
  frames_count integer not null check (frames_count > 0),
  is_simulated boolean not null default true,
  model_name text not null,
  model_version text not null,
  created_at timestamptz not null default now(),
  unique (run_id, segment_km_start, marking_type)
);

create index if not exists idx_paint_segment_aggregates_route_dir
  on public.paint_segment_aggregates(route_id, direction, segment_km_start);
create index if not exists idx_paint_segment_aggregates_run
  on public.paint_segment_aggregates(run_id);

-- RLS multi-organización
alter table public.frame_paint_metrics enable row level security;
alter table public.paint_segment_aggregates enable row level security;

drop policy if exists "frame_paint_metrics_select_org" on public.frame_paint_metrics;
create policy "frame_paint_metrics_select_org"
  on public.frame_paint_metrics for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "paint_segment_aggregates_select_org" on public.paint_segment_aggregates;
create policy "paint_segment_aggregates_select_org"
  on public.paint_segment_aggregates for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

grant select on public.frame_paint_metrics, public.paint_segment_aggregates to authenticated;
grant all on public.frame_paint_metrics, public.paint_segment_aggregates to service_role;
