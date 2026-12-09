-- Hito 2.2: Trabajos de demarcación horizontal, garantías y vinculación automática con relevamientos.

create table if not exists public.marking_works (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  route_id uuid not null references public.routes(id) on delete restrict,
  direction text not null check (direction in ('ascendente', 'descendente')),
  km_from numeric(8, 3) not null,
  km_to numeric(8, 3) not null,
  marking_type text not null check (marking_type in ('borde', 'eje', 'otras')),
  material text not null,
  executed_at date not null,
  warranty_ends_at date not null,
  responsible text not null,
  notes text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint chk_marking_work_dates check (warranty_ends_at >= executed_at)
);

create index if not exists idx_marking_works_org_route
  on public.marking_works(org_id, route_id, direction, executed_at desc);

create table if not exists public.survey_marking_works (
  org_id uuid not null references public.organizations(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  marking_work_id uuid not null references public.marking_works(id) on delete cascade,
  linked_automatically boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (survey_id, marking_work_id)
);

create index if not exists idx_survey_marking_works_work
  on public.survey_marking_works(marking_work_id);

-- RLS multi-organización
alter table public.marking_works enable row level security;
alter table public.survey_marking_works enable row level security;

drop policy if exists "marking_works_select_org" on public.marking_works;
create policy "marking_works_select_org"
  on public.marking_works for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "marking_works_insert_org" on public.marking_works;
create policy "marking_works_insert_org"
  on public.marking_works for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.routes r
      where r.id = route_id and r.org_id = org_id
    )
  );

drop policy if exists "marking_works_update_org" on public.marking_works;
create policy "marking_works_update_org"
  on public.marking_works for update
  to authenticated
  using (org_id in (select public.user_org_ids()))
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.routes r
      where r.id = route_id and r.org_id = org_id
    )
  );

drop policy if exists "marking_works_delete_org" on public.marking_works;
create policy "marking_works_delete_org"
  on public.marking_works for delete
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "survey_marking_works_select_org" on public.survey_marking_works;
create policy "survey_marking_works_select_org"
  on public.survey_marking_works for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "survey_marking_works_insert_org" on public.survey_marking_works;
create policy "survey_marking_works_insert_org"
  on public.survey_marking_works for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.surveys s
      where s.id = survey_id and s.org_id = org_id
    )
    and exists (
      select 1 from public.marking_works w
      where w.id = marking_work_id and w.org_id = org_id
    )
  );

drop policy if exists "survey_marking_works_delete_org" on public.survey_marking_works;
create policy "survey_marking_works_delete_org"
  on public.survey_marking_works for delete
  to authenticated
  using (org_id in (select public.user_org_ids()));

grant select, insert, update, delete on public.marking_works to authenticated;
grant select, insert, delete on public.survey_marking_works to authenticated;
grant all on public.marking_works, public.survey_marking_works to service_role;

-- Funciones y triggers de vinculación automática por tramo, sentido y vigencia de garantía
create or replace function public.sync_marking_works_for_survey(p_survey_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_s public.surveys%rowtype;
begin
  select * into v_s
  from public.surveys
  where id = p_survey_id;

  if not found then
    return;
  end if;

  delete from public.survey_marking_works smw
  where smw.survey_id = v_s.id
    and smw.linked_automatically = true
    and not exists (
      select 1
      from public.marking_works w
      where w.id = smw.marking_work_id
        and w.org_id = v_s.org_id
        and w.route_id = v_s.route_id
        and w.direction = v_s.direction
        and v_s.km_from is not null
        and v_s.km_to is not null
        and least(v_s.km_from, v_s.km_to) <= greatest(w.km_from, w.km_to)
        and greatest(v_s.km_from, v_s.km_to) >= least(w.km_from, w.km_to)
        and v_s.survey_date between w.executed_at and w.warranty_ends_at
    );

  if v_s.km_from is not null and v_s.km_to is not null then
    insert into public.survey_marking_works (org_id, survey_id, marking_work_id, linked_automatically)
    select
      v_s.org_id,
      v_s.id,
      w.id,
      true
    from public.marking_works w
    where w.org_id = v_s.org_id
      and w.route_id = v_s.route_id
      and w.direction = v_s.direction
      and least(v_s.km_from, v_s.km_to) <= greatest(w.km_from, w.km_to)
      and greatest(v_s.km_from, v_s.km_to) >= least(w.km_from, w.km_to)
      and v_s.survey_date between w.executed_at and w.warranty_ends_at
    on conflict (survey_id, marking_work_id) do nothing;
  end if;
end;
$$;

create or replace function public.sync_surveys_for_marking_work(p_work_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_w public.marking_works%rowtype;
begin
  select * into v_w
  from public.marking_works
  where id = p_work_id;

  if not found then
    return;
  end if;

  delete from public.survey_marking_works smw
  where smw.marking_work_id = v_w.id
    and smw.linked_automatically = true
    and not exists (
      select 1
      from public.surveys s
      where s.id = smw.survey_id
        and s.org_id = v_w.org_id
        and s.route_id = v_w.route_id
        and s.direction = v_w.direction
        and s.km_from is not null
        and s.km_to is not null
        and least(s.km_from, s.km_to) <= greatest(v_w.km_from, v_w.km_to)
        and greatest(s.km_from, s.km_to) >= least(v_w.km_from, v_w.km_to)
        and s.survey_date between v_w.executed_at and v_w.warranty_ends_at
    );

  insert into public.survey_marking_works (org_id, survey_id, marking_work_id, linked_automatically)
  select
    v_w.org_id,
    s.id,
    v_w.id,
    true
  from public.surveys s
  where s.org_id = v_w.org_id
    and s.route_id = v_w.route_id
    and s.direction = v_w.direction
    and s.km_from is not null
    and s.km_to is not null
    and least(s.km_from, s.km_to) <= greatest(v_w.km_from, v_w.km_to)
    and greatest(s.km_from, s.km_to) >= least(v_w.km_from, v_w.km_to)
    and s.survey_date between v_w.executed_at and v_w.warranty_ends_at
  on conflict (survey_id, marking_work_id) do nothing;
end;
$$;

create or replace function public.trg_sync_marking_works_from_survey()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.sync_marking_works_for_survey(new.id);
  return new;
end;
$$;

drop trigger if exists trg_surveys_sync_marking_works on public.surveys;
create trigger trg_surveys_sync_marking_works
after insert or update of route_id, direction, km_from, km_to, survey_date on public.surveys
for each row execute function public.trg_sync_marking_works_from_survey();

create or replace function public.trg_sync_surveys_from_marking_work()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.sync_surveys_for_marking_work(new.id);
  return new;
end;
$$;

drop trigger if exists trg_marking_works_sync_surveys on public.marking_works;
create trigger trg_marking_works_sync_surveys
after insert or update of route_id, direction, km_from, km_to, executed_at, warranty_ends_at on public.marking_works
for each row execute function public.trg_sync_surveys_from_marking_work();

-- Vista consolidada de estado de garantías (respetando RLS vía security_invoker)
create or replace view public.marking_works_status_view
with (security_invoker = true) as
select
  w.id,
  w.org_id,
  w.route_id,
  r.code as route_code,
  r.name as route_name,
  w.direction,
  w.km_from,
  w.km_to,
  w.marking_type,
  w.material,
  w.executed_at,
  w.warranty_ends_at,
  w.responsible,
  w.notes,
  w.created_at,
  (w.warranty_ends_at - current_date)::integer as days_remaining,
  coalesce(stats.linked_surveys_count, 0)::integer as linked_surveys_count,
  coalesce(stats.post_execution_surveys_count, 0)::integer as post_execution_surveys_count,
  stats.latest_survey_date
from public.marking_works w
join public.routes r on r.id = w.route_id
left join lateral (
  select
    count(*)::integer as linked_surveys_count,
    count(*) filter (where s.survey_date >= w.executed_at)::integer as post_execution_surveys_count,
    max(s.survey_date) as latest_survey_date
  from public.survey_marking_works smw
  join public.surveys s on s.id = smw.survey_id
  where smw.marking_work_id = w.id
) stats on true;

grant select on public.marking_works_status_view to authenticated, service_role;
