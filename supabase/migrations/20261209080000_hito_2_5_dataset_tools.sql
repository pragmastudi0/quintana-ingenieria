-- Hito 2.5: Versiones inmutables de dataset (COCO), trazabilidad de licencias/anotadores y evaluaciones de modelo.

create table if not exists public.dataset_versions (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  version text not null,
  description text,
  split_config jsonb not null default '{}'::jsonb,
  manifest jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (org_id, name, version)
);

create table if not exists public.dataset_items (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  dataset_version_id uuid not null references public.dataset_versions(id) on delete restrict,
  frame_id uuid references public.video_frames(id) on delete set null,
  split text not null check (split in ('train', 'val', 'test')),
  route_segment_key text not null,
  image_filename text not null,
  image_sha256 text not null,
  image_license text not null,
  annotated_by text not null,
  annotations jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_dataset_items_version_split
  on public.dataset_items(dataset_version_id, split);

create table if not exists public.model_evaluations (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  dataset_version_id uuid not null references public.dataset_versions(id) on delete restrict,
  model_name text not null,
  model_version text not null,
  task_type text not null check (task_type in ('pavement', 'paint')),
  metrics jsonb not null,
  evaluated_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create index if not exists idx_model_evaluations_dataset
  on public.model_evaluations(dataset_version_id, created_at desc);

-- Inmutabilidad append-only (reutiliza prevent_append_only_mutation de Etapa 1)
drop trigger if exists trg_dataset_versions_immutable on public.dataset_versions;
create trigger trg_dataset_versions_immutable
before update or delete on public.dataset_versions
for each row execute function public.prevent_append_only_mutation();

drop trigger if exists trg_dataset_items_immutable on public.dataset_items;
create trigger trg_dataset_items_immutable
before update or delete on public.dataset_items
for each row execute function public.prevent_append_only_mutation();

drop trigger if exists trg_model_evaluations_immutable on public.model_evaluations;
create trigger trg_model_evaluations_immutable
before update or delete on public.model_evaluations
for each row execute function public.prevent_append_only_mutation();

-- RLS multi-organización
alter table public.dataset_versions enable row level security;
alter table public.dataset_items enable row level security;
alter table public.model_evaluations enable row level security;

drop policy if exists "dataset_versions_select_org" on public.dataset_versions;
create policy "dataset_versions_select_org"
  on public.dataset_versions for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "dataset_versions_insert_org" on public.dataset_versions;
create policy "dataset_versions_insert_org"
  on public.dataset_versions for insert
  to authenticated
  with check (org_id in (select public.user_org_ids()));

drop policy if exists "dataset_items_select_org" on public.dataset_items;
create policy "dataset_items_select_org"
  on public.dataset_items for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "dataset_items_insert_org" on public.dataset_items;
create policy "dataset_items_insert_org"
  on public.dataset_items for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.dataset_versions dv
      where dv.id = dataset_version_id and dv.org_id = org_id
    )
  );

drop policy if exists "model_evaluations_select_org" on public.model_evaluations;
create policy "model_evaluations_select_org"
  on public.model_evaluations for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "model_evaluations_insert_org" on public.model_evaluations;
create policy "model_evaluations_insert_org"
  on public.model_evaluations for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.dataset_versions dv
      where dv.id = dataset_version_id and dv.org_id = org_id
    )
  );

grant select, insert on public.dataset_versions, public.dataset_items, public.model_evaluations to authenticated;
grant all on public.dataset_versions, public.dataset_items, public.model_evaluations to service_role;
