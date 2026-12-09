-- Hito 2.6: Informes PDF defendibles, versionado inmutable, verificación pública de hash
-- y rol 'client_reader' (lector del comitente) estrictamente aislado por RLS.

-- 1. Rol 'client_reader' aislado de tablas operativas y habilitado solo en informes compartidos
alter table public.organization_members
  drop constraint if exists organization_members_role_check;

alter table public.organization_members
  add constraint organization_members_role_check
  check (role in ('admin', 'validator', 'operator', 'viewer', 'client_reader'));

create or replace function public.user_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select org_id
  from public.organization_members
  where user_id = auth.uid()
    and role <> 'client_reader';
$$;

create or replace function public.user_all_org_ids()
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

grant execute on function public.user_all_org_ids() to authenticated, service_role;

drop policy if exists "organizations_select_member" on public.organizations;
create policy "organizations_select_member"
  on public.organizations for select
  to authenticated
  using (id in (select public.user_all_org_ids()));

drop policy if exists "organization_members_select_own_org" on public.organization_members;
create policy "organization_members_select_own_org"
  on public.organization_members for select
  to authenticated
  using (
    org_id in (select public.user_org_ids())
    or user_id = auth.uid()
  );

-- 2. Tablas reports y report_shares
create table if not exists public.reports (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  route_id uuid not null references public.routes(id) on delete restrict,
  direction text not null check (direction in ('ascendente', 'descendente')),
  marking_work_id uuid references public.marking_works(id) on delete set null,
  date_from date not null,
  date_to date not null,
  title text not null,
  client_name text not null,
  scope_text text not null,
  status text not null default 'borrador' check (status in ('borrador', 'emitido')),
  version_number integer,
  contains_simulated boolean not null default false,
  pdf_storage_path text,
  pdf_sha256 text,
  snapshot jsonb not null default '{}'::jsonb,
  system_version text not null default '2.0.0',
  emitted_by uuid references auth.users(id),
  emitted_at timestamptz,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_report_dates check (date_to >= date_from)
);

create unique index if not exists idx_reports_emitted_version
  on public.reports(org_id, route_id, direction, version_number)
  where status = 'emitido' and version_number is not null;

create table if not exists public.report_shares (
  report_id uuid not null references public.reports(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  shared_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  primary key (report_id, user_id)
);

-- Inmutabilidad de informes emitidos y bloqueo estricto de emisión con datos simulados
create or replace function public.prevent_emitted_report_mutation()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'emitido' then
    raise exception 'Los informes emitidos son inmutables y no pueden modificarse ni eliminarse';
  end if;

  if tg_op = 'UPDATE' and new.status = 'emitido' and new.contains_simulated = true then
    raise exception 'No se puede emitir como versión final un informe que contiene resultados simulados';
  end if;

  if tg_op = 'UPDATE' then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_reports_emitted_immutable on public.reports;
create trigger trg_reports_emitted_immutable
before update or delete on public.reports
for each row execute function public.prevent_emitted_report_mutation();

create or replace function public.block_simulated_report_insert_emitted()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'emitido' and new.contains_simulated = true then
    raise exception 'No se puede crear emitido un informe que contiene resultados simulados';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_reports_insert_simulated_guard on public.reports;
create trigger trg_reports_insert_simulated_guard
before insert on public.reports
for each row execute function public.block_simulated_report_insert_emitted();

-- RLS reports y report_shares
alter table public.reports enable row level security;
alter table public.report_shares enable row level security;

drop policy if exists "reports_select_internal_or_shared" on public.reports;
create policy "reports_select_internal_or_shared"
  on public.reports for select
  to authenticated
  using (
    org_id in (select public.user_org_ids())
    or exists (
      select 1 from public.report_shares rs
      where rs.report_id = reports.id
        and rs.user_id = auth.uid()
    )
  );

drop policy if exists "reports_insert_internal" on public.reports;
create policy "reports_insert_internal"
  on public.reports for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.routes r
      where r.id = route_id and r.org_id = org_id
    )
  );

drop policy if exists "reports_update_internal" on public.reports;
create policy "reports_update_internal"
  on public.reports for update
  to authenticated
  using (org_id in (select public.user_org_ids()))
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.routes r
      where r.id = route_id and r.org_id = org_id
    )
  );

drop policy if exists "reports_delete_internal" on public.reports;
create policy "reports_delete_internal"
  on public.reports for delete
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "report_shares_select" on public.report_shares;
create policy "report_shares_select"
  on public.report_shares for select
  to authenticated
  using (
    org_id in (select public.user_org_ids())
    or user_id = auth.uid()
  );

drop policy if exists "report_shares_insert_internal" on public.report_shares;
create policy "report_shares_insert_internal"
  on public.report_shares for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.reports r
      where r.id = report_id and r.org_id = org_id
    )
  );

drop policy if exists "report_shares_delete_internal" on public.report_shares;
create policy "report_shares_delete_internal"
  on public.report_shares for delete
  to authenticated
  using (org_id in (select public.user_org_ids()));

grant select, insert, update, delete on public.reports to authenticated;
grant select, insert, delete on public.report_shares to authenticated;
grant all on public.reports, public.report_shares to service_role;

-- 3. Bucket privado survey-reports para PDFs emitidos
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'survey-reports',
  'survey-reports',
  false,
  52428800,
  array['application/pdf']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.can_read_report_storage_object(object_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select (
    public.storage_object_org_id(object_name) in (select public.user_org_ids())
    or exists (
      select 1
      from public.reports r
      join public.report_shares rs on rs.report_id = r.id
      where r.pdf_storage_path = object_name
        and rs.user_id = auth.uid()
    )
  );
$$;

grant execute on function public.can_read_report_storage_object(text) to authenticated, service_role;

drop policy if exists "survey_reports_select" on storage.objects;
create policy "survey_reports_select"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'survey-reports'
    and public.can_read_report_storage_object(name)
  );

drop policy if exists "survey_reports_insert" on storage.objects;
create policy "survey_reports_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'survey-reports'
    and public.storage_object_org_id(name) in (select public.user_org_ids())
  );

drop policy if exists "survey_reports_update" on storage.objects;
create policy "survey_reports_update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'survey-reports'
    and public.storage_object_org_id(name) in (select public.user_org_ids())
  )
  with check (
    bucket_id = 'survey-reports'
    and public.storage_object_org_id(name) in (select public.user_org_ids())
  );

-- 4. RPCs para armado de evidencia, emisión inmutable, compartición y verificación pública
create or replace function public.get_report_evidence_bundle(p_report_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, auth, extensions
as $$
declare
  v_report public.reports%rowtype;
  v_route public.routes%rowtype;
  v_work jsonb := null;
  v_surveys jsonb := '[]'::jsonb;
  v_validated_obs jsonb := '[]'::jsonb;
  v_videos jsonb := '[]'::jsonb;
  v_frames jsonb := '[]'::jsonb;
  v_paint_segments jsonb := '[]'::jsonb;
  v_has_sim boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Debés iniciar sesión para consultar el informe';
  end if;

  select r.* into v_report
  from public.reports r
  where r.id = p_report_id
    and (
      r.org_id in (select public.user_org_ids())
      or exists (
        select 1 from public.report_shares rs
        where rs.report_id = r.id and rs.user_id = auth.uid()
      )
    );

  if not found then
    raise exception 'Informe no encontrado o sin permisos';
  end if;

  select * into v_route
  from public.routes
  where id = v_report.route_id;

  if v_report.marking_work_id is not null then
    select to_jsonb(w) into v_work
    from public.marking_works w
    where w.id = v_report.marking_work_id;
  end if;

  with matched_surveys as (
    select
      s.id,
      s.survey_date,
      s.camera_model,
      s.gps_source,
      s.km_from,
      s.km_to,
      pr.id as latest_run_id,
      pr.model_name,
      pr.model_version,
      coalesce(pr.is_simulated, false) as is_simulated,
      pr.quality_summary
    from public.surveys s
    left join lateral (
      select p.id, p.model_name, p.model_version, p.is_simulated, p.quality_summary
      from public.processing_runs p
      where p.survey_id = s.id and p.status <> 'cancelado'
      order by p.created_at desc
      limit 1
    ) pr on true
    where s.org_id = v_report.org_id
      and s.route_id = v_report.route_id
      and s.direction = v_report.direction
      and s.survey_date between v_report.date_from and v_report.date_to
    order by s.survey_date asc, s.created_at asc
  ),
  obs_val as (
    select
      ows.id,
      ows.survey_id,
      ms.survey_date,
      ows.frame_id,
      ows.video_id,
      ows.class_code,
      ows.effective_class_code,
      ic.label_es as effective_class_label,
      ows.effective_severity,
      ows.validation_status,
      ows.technical_note,
      ows.chainage_km,
      ows.chainage_is_estimated,
      ows.position_confidence,
      ows.model_name,
      ows.model_version,
      ows.is_simulated,
      ows.validated_at,
      coalesce(u.raw_user_meta_data->>'full_name', u.email::text, 'Validador') as validator_name,
      vf.storage_path as frame_storage_path,
      vf.sha256 as frame_sha256,
      vf.is_uploaded_evidence
    from matched_surveys ms
    join public.observations_with_status ows on ows.survey_id = ms.id
    join public.indicator_classes ic on ic.code = ows.effective_class_code
    join public.video_frames vf on vf.id = ows.frame_id
    left join auth.users u on u.id = ows.validated_by
    where (ms.latest_run_id is null or ows.run_id = ms.latest_run_id)
      and ows.validation_status in ('confirmado', 'corregido', 'rechazado')
    order by ms.survey_date asc, ows.chainage_km asc nulls last
  ),
  vids as (
    select distinct on (sv.id)
      sv.id,
      sv.survey_id,
      ms.survey_date,
      sv.chapter_index,
      sv.original_filename,
      sv.sha256,
      sv.duration_seconds,
      sv.width,
      sv.height
    from matched_surveys ms
    join public.survey_videos sv on sv.survey_id = ms.id
    order by sv.id
  ),
  cited_frames as (
    select distinct on (ov.frame_id)
      ov.frame_id,
      ov.survey_id,
      ov.survey_date,
      ov.chainage_km,
      ov.position_confidence,
      ov.frame_storage_path as storage_path,
      ov.frame_sha256 as sha256,
      ov.is_uploaded_evidence
    from obs_val ov
    order by ov.frame_id
  ),
  paints as (
    select
      psa.survey_id,
      ms.survey_date,
      psa.segment_km_start,
      psa.segment_km_end,
      psa.marking_type,
      psa.avg_visible_continuity_pct,
      psa.frames_count,
      psa.is_simulated,
      psa.model_name,
      psa.model_version
    from matched_surveys ms
    join public.paint_segment_aggregates psa on psa.survey_id = ms.id
    where (ms.latest_run_id is null or psa.run_id = ms.latest_run_id)
    order by psa.segment_km_start asc, ms.survey_date asc, psa.marking_type asc
  )
  select
    coalesce((select jsonb_agg(to_jsonb(ms)) from matched_surveys ms), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(ov)) from obs_val ov), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(vd)) from vids vd), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(cf)) from cited_frames cf), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(pt)) from paints pt), '[]'::jsonb),
    (
      v_report.contains_simulated
      or exists (select 1 from matched_surveys where is_simulated = true)
      or exists (select 1 from obs_val where is_simulated = true)
      or exists (select 1 from paints where is_simulated = true)
    )
  into v_surveys, v_validated_obs, v_videos, v_frames, v_paint_segments, v_has_sim;

  return jsonb_build_object(
    'report', to_jsonb(v_report),
    'route', jsonb_build_object('id', v_route.id, 'code', v_route.code, 'name', v_route.name),
    'marking_work', v_work,
    'surveys', v_surveys,
    'validated_observations', v_validated_obs,
    'original_videos', v_videos,
    'evidence_frames', v_frames,
    'paint_segments', v_paint_segments,
    'contains_simulated', coalesce(v_has_sim, false)
  );
end;
$$;

revoke all on function public.get_report_evidence_bundle(uuid) from public, anon;
grant execute on function public.get_report_evidence_bundle(uuid) to authenticated, service_role;

create or replace function public.emit_report(
  p_report_id uuid,
  p_pdf_storage_path text,
  p_pdf_sha256 text,
  p_snapshot jsonb default '{}'::jsonb
)
returns public.reports
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid;
  v_report public.reports%rowtype;
  v_next_version integer;
  v_has_sim boolean;
  v_updated public.reports%rowtype;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Debés iniciar sesión para emitir informes';
  end if;

  select * into v_report
  from public.reports
  where id = p_report_id
    and org_id in (select public.user_org_ids())
  for update;

  if not found then
    raise exception 'Informe no encontrado o sin permisos de emisión';
  end if;

  if v_report.status = 'emitido' then
    raise exception 'El informe ya fue emitido y es inmutable';
  end if;

  select (
    v_report.contains_simulated
    or exists (
      select 1
      from public.surveys s
      join public.processing_runs pr on pr.survey_id = s.id
      where s.org_id = v_report.org_id
        and s.route_id = v_report.route_id
        and s.direction = v_report.direction
        and s.survey_date between v_report.date_from and v_report.date_to
        and pr.status <> 'cancelado'
        and pr.is_simulated = true
    )
  ) into v_has_sim;

  if v_has_sim then
    raise exception 'No se puede emitir como versión final un informe que contiene resultados simulados';
  end if;

  if coalesce(p_pdf_sha256, '') !~* '^[0-9a-f]{64}$' then
    raise exception 'El SHA-256 del PDF emitido debe ser un hash hex de 64 caracteres';
  end if;

  select coalesce(max(version_number), 0) + 1
  into v_next_version
  from public.reports
  where org_id = v_report.org_id
    and route_id = v_report.route_id
    and direction = v_report.direction
    and status = 'emitido';

  update public.reports
  set
    status = 'emitido',
    version_number = v_next_version,
    pdf_storage_path = p_pdf_storage_path,
    pdf_sha256 = lower(p_pdf_sha256),
    snapshot = coalesce(p_snapshot, '{}'::jsonb),
    emitted_by = v_uid,
    emitted_at = now()
  where id = v_report.id
  returning * into v_updated;

  return v_updated;
end;
$$;

revoke all on function public.emit_report(uuid, text, text, jsonb) from public, anon;
grant execute on function public.emit_report(uuid, text, text, jsonb) to authenticated, service_role;

create or replace function public.share_report_with_email(
  p_report_id uuid,
  p_email text
)
returns public.report_shares
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid;
  v_report public.reports%rowtype;
  v_target_user_id uuid;
  v_share public.report_shares%rowtype;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Debés iniciar sesión para compartir informes';
  end if;

  select * into v_report
  from public.reports
  where id = p_report_id
    and org_id in (select public.user_org_ids());

  if not found then
    raise exception 'Informe no encontrado o sin permisos';
  end if;

  select id into v_target_user_id
  from auth.users
  where lower(email) = lower(btrim(p_email))
  limit 1;

  if v_target_user_id is null then
    raise exception 'No existe un usuario registrado con el email %', p_email;
  end if;

  insert into public.organization_members (org_id, user_id, role)
  values (v_report.org_id, v_target_user_id, 'client_reader')
  on conflict (org_id, user_id) do nothing;

  insert into public.report_shares (report_id, org_id, user_id, shared_by)
  values (v_report.id, v_report.org_id, v_target_user_id, v_uid)
  on conflict (report_id, user_id) do update
  set shared_by = excluded.shared_by
  returning * into v_share;

  return v_share;
end;
$$;

revoke all on function public.share_report_with_email(uuid, text) from public, anon;
grant execute on function public.share_report_with_email(uuid, text) to authenticated, service_role;

create or replace function public.verify_evidence_hash(p_sha256 text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_clean text;
  v_report public.reports%rowtype;
  v_video public.survey_videos%rowtype;
  v_frame public.video_frames%rowtype;
begin
  v_clean := lower(btrim(coalesce(p_sha256, '')));
  if v_clean !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object(
      'found', false,
      'sha256', v_clean,
      'error', 'Formato inválido: se espera SHA-256 hexadecimal de 64 caracteres'
    );
  end if;

  select * into v_report
  from public.reports
  where status = 'emitido'
    and lower(pdf_sha256) = v_clean
  order by emitted_at desc
  limit 1;

  if found then
    return jsonb_build_object(
      'found', true,
      'sha256', v_clean,
      'entity_type', 'informe_emitido',
      'label', v_report.title,
      'recorded_at', v_report.emitted_at,
      'version_number', v_report.version_number,
      'contains_simulated', v_report.contains_simulated
    );
  end if;

  select * into v_video
  from public.survey_videos
  where lower(sha256) = v_clean
  limit 1;

  if found then
    return jsonb_build_object(
      'found', true,
      'sha256', v_clean,
      'entity_type', 'video_original',
      'label', v_video.original_filename,
      'recorded_at', coalesce(v_video.recorded_at, v_video.created_at),
      'version_number', null
    );
  end if;

  select * into v_frame
  from public.video_frames
  where lower(sha256) = v_clean
  order by is_uploaded_evidence desc, created_at asc
  limit 1;

  if found then
    return jsonb_build_object(
      'found', true,
      'sha256', v_clean,
      'entity_type', 'fotograma_evidencia',
      'label', 'Fotograma #' || v_frame.frame_index::text || ' (' || coalesce('km ' || v_frame.chainage_km::text, 'sin progresiva') || ')',
      'recorded_at', coalesce(v_frame.captured_at, v_frame.created_at),
      'version_number', null
    );
  end if;

  return jsonb_build_object(
    'found', false,
    'sha256', v_clean,
    'entity_type', null,
    'label', null,
    'recorded_at', null,
    'version_number', null
  );
end;
$$;

grant usage on schema public to anon;
revoke all on function public.verify_evidence_hash(text) from public;
grant execute on function public.verify_evidence_hash(text) to anon, authenticated, service_role;
