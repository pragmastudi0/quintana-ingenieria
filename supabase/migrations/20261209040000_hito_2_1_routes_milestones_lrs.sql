-- Hito 2.1: Catálogo de rutas, ejes geográficos, mojones calibrados y referencia lineal PostGIS.

-- 1. Configuración de umbral fuera de ruta en routes
alter table public.routes
  add column if not exists off_route_threshold_m numeric(6, 2) not null default 30.0
  check (off_route_threshold_m > 0);

-- 2. Tabla de mojones con progresiva conocida (km + coordenada WGS84)
create table if not exists public.route_milestones (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  route_id uuid not null references public.routes(id) on delete cascade,
  km numeric(8, 3) not null,
  label text,
  geom extensions.geometry(Point, 4326) not null,
  axis_fraction double precision,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (route_id, km)
);

create index if not exists idx_route_milestones_route_frac
  on public.route_milestones(route_id, axis_fraction);
create index if not exists idx_route_milestones_geom
  on public.route_milestones using gist (geom);

alter table public.route_milestones enable row level security;

drop policy if exists "route_milestones_select_org" on public.route_milestones;
create policy "route_milestones_select_org"
  on public.route_milestones for select
  to authenticated
  using (org_id in (select public.user_org_ids()));

drop policy if exists "route_milestones_insert_org" on public.route_milestones;
create policy "route_milestones_insert_org"
  on public.route_milestones for insert
  to authenticated
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.routes r
      where r.id = route_id and r.org_id = org_id
    )
  );

drop policy if exists "route_milestones_update_org" on public.route_milestones;
create policy "route_milestones_update_org"
  on public.route_milestones for update
  to authenticated
  using (org_id in (select public.user_org_ids()))
  with check (
    org_id in (select public.user_org_ids())
    and exists (
      select 1 from public.routes r
      where r.id = route_id and r.org_id = org_id
    )
  );

drop policy if exists "route_milestones_delete_org" on public.route_milestones;
create policy "route_milestones_delete_org"
  on public.route_milestones for delete
  to authenticated
  using (org_id in (select public.user_org_ids()));

grant select, insert, update, delete on public.route_milestones to authenticated;
grant all on public.route_milestones to service_role;

-- 3. Columnas de distancia perpendicular, fuera de ruta y sentido detectado en fotogramas y observaciones
alter table public.video_frames
  add column if not exists axis_distance_m numeric(8, 2),
  add column if not exists is_off_route boolean not null default false,
  add column if not exists detected_direction text check (detected_direction in ('ascendente', 'descendente'));

alter table public.observations
  add column if not exists axis_distance_m numeric(8, 2),
  add column if not exists is_off_route boolean not null default false,
  add column if not exists detected_direction text check (detected_direction in ('ascendente', 'descendente'));

-- 4. Triggers para mantener axis_fraction sincronizado con el eje de la ruta
create or replace function public.sync_milestone_axis_fraction()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_axis extensions.geometry(LineString, 4326);
begin
  select axis_geom into v_axis
  from public.routes
  where id = new.route_id;

  if v_axis is not null then
    new.axis_fraction := extensions.ST_LineLocatePoint(v_axis, new.geom);
  else
    new.axis_fraction := null;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_route_milestone_axis_fraction on public.route_milestones;
create trigger trg_route_milestone_axis_fraction
before insert or update of route_id, geom on public.route_milestones
for each row execute function public.sync_milestone_axis_fraction();

create or replace function public.recompute_route_milestones_fraction()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if new.axis_geom is distinct from old.axis_geom then
    update public.route_milestones
    set axis_fraction = case
      when new.axis_geom is not null then extensions.ST_LineLocatePoint(new.axis_geom, geom)
      else null
    end
    where route_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_route_axis_recompute_milestones on public.routes;
create trigger trg_route_axis_recompute_milestones
after update of axis_geom on public.routes
for each row execute function public.recompute_route_milestones_fraction();

-- 5. RPCs de gestión de eje, mojones y proyección LRS (LineLocatePoint)
create or replace function public.set_route_axis_geojson(
  p_route_id uuid,
  p_geojson jsonb,
  p_off_route_threshold_m numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_route public.routes%rowtype;
  v_geom extensions.geometry;
  v_length_m double precision;
  v_points integer;
begin
  if auth.uid() is null then
    raise exception 'Debés iniciar sesión para modificar el eje de una ruta';
  end if;

  select * into v_route
  from public.routes
  where id = p_route_id
    and org_id in (select public.user_org_ids());

  if not found then
    raise exception 'Ruta no encontrada o sin permisos';
  end if;

  if p_geojson is null or coalesce(p_geojson->>'type', '') <> 'LineString' then
    raise exception 'El eje debe ser un GeoJSON de tipo LineString';
  end if;

  v_geom := extensions.ST_SetSRID(extensions.ST_GeomFromGeoJSON(p_geojson::text), 4326);
  v_points := extensions.ST_NPoints(v_geom);
  if v_points < 2 then
    raise exception 'El eje de la ruta debe tener al menos 2 puntos';
  end if;

  v_length_m := extensions.ST_Length(v_geom::extensions.geography);
  if v_length_m <= 0 then
    raise exception 'El eje de la ruta no puede tener longitud cero';
  end if;

  update public.routes
  set
    axis_geom = v_geom,
    off_route_threshold_m = coalesce(p_off_route_threshold_m, off_route_threshold_m)
  where id = p_route_id;

  return jsonb_build_object(
    'route_id', p_route_id,
    'length_km', round((v_length_m / 1000.0)::numeric, 3),
    'points_count', v_points
  );
end;
$$;

revoke all on function public.set_route_axis_geojson(uuid, jsonb, numeric) from public, anon;
grant execute on function public.set_route_axis_geojson(uuid, jsonb, numeric) to authenticated, service_role;

create or replace function public.upsert_route_milestone(
  p_route_id uuid,
  p_km numeric,
  p_lon double precision,
  p_lat double precision,
  p_label text default null
)
returns public.route_milestones
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_route public.routes%rowtype;
  v_row public.route_milestones%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Debés iniciar sesión para cargar mojones';
  end if;

  select * into v_route
  from public.routes
  where id = p_route_id
    and org_id in (select public.user_org_ids());

  if not found then
    raise exception 'Ruta no encontrada o sin permisos';
  end if;

  insert into public.route_milestones (
    org_id,
    route_id,
    km,
    label,
    geom,
    created_by
  )
  values (
    v_route.org_id,
    p_route_id,
    round(p_km::numeric, 3),
    nullif(btrim(coalesce(p_label, '')), ''),
    extensions.ST_SetSRID(extensions.ST_MakePoint(p_lon, p_lat), 4326),
    auth.uid()
  )
  on conflict (route_id, km) do update
  set
    label = excluded.label,
    geom = excluded.geom
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.upsert_route_milestone(uuid, numeric, double precision, double precision, text) from public, anon;
grant execute on function public.upsert_route_milestone(uuid, numeric, double precision, double precision, text) to authenticated, service_role;

create or replace function public.get_route_geometry_summary(
  p_route_id uuid
)
returns jsonb
language sql
stable
security invoker
set search_path = public, extensions
as $$
  select jsonb_build_object(
    'route_id', r.id,
    'code', r.code,
    'name', r.name,
    'off_route_threshold_m', r.off_route_threshold_m,
    'axis_geojson', case
      when r.axis_geom is not null then extensions.ST_AsGeoJSON(r.axis_geom)::jsonb
      else null
    end,
    'length_km', case
      when r.axis_geom is not null then round((extensions.ST_Length(r.axis_geom::extensions.geography) / 1000.0)::numeric, 3)
      else null
    end,
    'milestones', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', m.id,
            'km', m.km,
            'label', m.label,
            'lat', extensions.ST_Y(m.geom),
            'lon', extensions.ST_X(m.geom),
            'axis_fraction', m.axis_fraction
          )
          order by m.km asc
        )
        from public.route_milestones m
        where m.route_id = r.id
      ),
      '[]'::jsonb
    )
  )
  from public.routes r
  where r.id = p_route_id;
$$;

revoke all on function public.get_route_geometry_summary(uuid) from public, anon;
grant execute on function public.get_route_geometry_summary(uuid) to authenticated, service_role;

create or replace function public.project_point_on_route(
  p_route_id uuid,
  p_lon double precision,
  p_lat double precision,
  p_heading_deg double precision default null,
  p_max_distance_m double precision default null
)
returns table (
  chainage_km numeric(8, 3),
  position_confidence text,
  axis_distance_m numeric(8, 2),
  is_off_route boolean,
  detected_direction text,
  axis_fraction double precision
)
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_route public.routes%rowtype;
  v_pt extensions.geometry(Point, 4326);
  v_dist_m double precision;
  v_threshold_m double precision;
  v_frac double precision;
  v_len_m double precision;
  v_m_prev public.route_milestones%rowtype;
  v_m_next public.route_milestones%rowtype;
  v_has_prev boolean := false;
  v_has_next boolean := false;
  v_milestones_count integer := 0;
  v_min_frac double precision;
  v_max_frac double precision;
  v_chainage numeric(8, 3);
  v_conf text := 'none';
  v_dir text := null;
  v_f0 double precision;
  v_f1 double precision;
  v_p0 extensions.geometry(Point, 4326);
  v_p1 extensions.geometry(Point, 4326);
  v_axis_az double precision;
  v_diff double precision;
begin
  select * into v_route
  from public.routes
  where id = p_route_id;

  if not found or v_route.axis_geom is null then
    return query select
      null::numeric(8, 3),
      'none'::text,
      null::numeric(8, 2),
      false,
      null::text,
      null::double precision;
    return;
  end if;

  if p_lon is null or p_lat is null then
    return query select
      null::numeric(8, 3),
      'none'::text,
      null::numeric(8, 2),
      false,
      null::text,
      null::double precision;
    return;
  end if;

  v_pt := extensions.ST_SetSRID(extensions.ST_MakePoint(p_lon, p_lat), 4326);
  v_dist_m := extensions.ST_Distance(v_route.axis_geom::extensions.geography, v_pt::extensions.geography);
  v_threshold_m := coalesce(p_max_distance_m, v_route.off_route_threshold_m::double precision, 30.0);

  if v_dist_m > v_threshold_m then
    return query select
      null::numeric(8, 3),
      'none'::text,
      round(v_dist_m::numeric, 2),
      true,
      null::text,
      null::double precision;
    return;
  end if;

  v_frac := extensions.ST_LineLocatePoint(v_route.axis_geom, v_pt);
  v_len_m := extensions.ST_Length(v_route.axis_geom::extensions.geography);

  select count(*), min(rm.axis_fraction), max(rm.axis_fraction)
  into v_milestones_count, v_min_frac, v_max_frac
  from public.route_milestones rm
  where rm.route_id = p_route_id
    and rm.axis_fraction is not null;

  select rm.* into v_m_prev
  from public.route_milestones rm
  where rm.route_id = p_route_id
    and rm.axis_fraction is not null
    and rm.axis_fraction <= v_frac
  order by rm.axis_fraction desc
  limit 1;
  v_has_prev := found;

  select rm.* into v_m_next
  from public.route_milestones rm
  where rm.route_id = p_route_id
    and rm.axis_fraction is not null
    and rm.axis_fraction >= v_frac
  order by rm.axis_fraction asc
  limit 1;
  v_has_next := found;

  if v_milestones_count >= 2 and v_has_prev and v_has_next and v_m_prev.id <> v_m_next.id and abs(v_m_next.axis_fraction - v_m_prev.axis_fraction) > 1e-9 then
    v_chainage := round(
      (
        v_m_prev.km::double precision
        + ((v_frac - v_m_prev.axis_fraction) / (v_m_next.axis_fraction - v_m_prev.axis_fraction))
        * (v_m_next.km::double precision - v_m_prev.km::double precision)
      )::numeric,
      3
    );
    v_conf := 'B';
  elsif v_milestones_count >= 2 and v_has_prev and v_has_next and v_m_prev.id = v_m_next.id and v_frac >= v_min_frac and v_frac <= v_max_frac then
    v_chainage := round(v_m_prev.km, 3);
    v_conf := 'B';
  else
    v_chainage := round(((v_frac * v_len_m) / 1000.0)::numeric, 3);
    v_conf := 'C';
  end if;

  if p_heading_deg is not null and v_len_m > 0 then
    v_f0 := greatest(0.0, v_frac - 0.001);
    v_f1 := least(1.0, v_frac + 0.001);
    if v_f1 <= v_f0 then
      v_f0 := 0.0;
      v_f1 := 1.0;
    end if;
    v_p0 := extensions.ST_LineInterpolatePoint(v_route.axis_geom, v_f0);
    v_p1 := extensions.ST_LineInterpolatePoint(v_route.axis_geom, v_f1);
    if not extensions.ST_Equals(v_p0, v_p1) then
      v_axis_az := degrees(extensions.ST_Azimuth(v_p0::extensions.geography, v_p1::extensions.geography));
      v_diff := abs(mod(((p_heading_deg - v_axis_az + 540.0)::numeric), 360.0) - 180.0);
      if v_diff <= 90.0 then
        v_dir := 'ascendente';
      else
        v_dir := 'descendente';
      end if;
    end if;
  end if;

  return query select
    v_chainage,
    v_conf,
    round(v_dist_m::numeric, 2),
    false,
    v_dir,
    v_frac;
end;
$$;

revoke all on function public.project_point_on_route(uuid, double precision, double precision, double precision, double precision) from public, anon;
grant execute on function public.project_point_on_route(uuid, double precision, double precision, double precision, double precision) to authenticated, service_role;
