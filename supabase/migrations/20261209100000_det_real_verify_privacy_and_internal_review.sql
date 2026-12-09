-- Detección real (v1) - Partes C y A.5:
-- 1. Endurecer verify_evidence_hash para devolver exclusivamente coincidencia, tipo genérico, fecha y versión (nunca ubicaciones, org ni contenido).
-- 2. Bloquear emisión final de informes que incluyan resultados de modelos con license_status = 'internal_review' hasta que un admin apruebe el estado.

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

create or replace function public.get_report_evidence_bundle(p_report_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, auth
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
  v_has_internal_review boolean := false;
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
      coalesce(pr.license_status, 'verified') as license_status,
      pr.quality_summary
    from public.surveys s
    left join lateral (
      select p.id, p.model_name, p.model_version, p.is_simulated, p.license_status, p.quality_summary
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
      coalesce(pr_obs.license_status, 'verified') as license_status,
      ows.validated_at,
      coalesce(u.raw_user_meta_data->>'full_name', u.email::text, 'Validador') as validator_name,
      vf.storage_path as frame_storage_path,
      vf.sha256 as frame_sha256,
      vf.is_uploaded_evidence
    from matched_surveys ms
    join public.observations_with_status ows on ows.survey_id = ms.id
    join public.indicator_classes ic on ic.code = ows.effective_class_code
    join public.video_frames vf on vf.id = ows.frame_id
    left join public.processing_runs pr_obs on pr_obs.id = ows.run_id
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
    ),
    (
      exists (select 1 from matched_surveys where license_status = 'internal_review')
      or exists (select 1 from obs_val where license_status = 'internal_review')
      or exists (
        select 1
        from matched_surveys ms
        join public.frame_paint_metrics fpm on fpm.run_id = ms.latest_run_id
        where fpm.license_status = 'internal_review'
      )
    )
  into
    v_surveys,
    v_validated_obs,
    v_videos,
    v_frames,
    v_paint_segments,
    v_has_sim,
    v_has_internal_review;

  return jsonb_build_object(
    'report', to_jsonb(v_report),
    'route', jsonb_build_object('id', v_route.id, 'code', v_route.code, 'name', v_route.name),
    'marking_work', v_work,
    'surveys', v_surveys,
    'validated_observations', v_validated_obs,
    'original_videos', v_videos,
    'evidence_frames', v_frames,
    'paint_segments', v_paint_segments,
    'contains_simulated', coalesce(v_has_sim, false),
    'contains_internal_review', coalesce(v_has_internal_review, false)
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
  v_has_internal_review boolean;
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

  select (
    exists (
      select 1
      from public.surveys s
      join public.processing_runs pr on pr.survey_id = s.id
      where s.org_id = v_report.org_id
        and s.route_id = v_report.route_id
        and s.direction = v_report.direction
        and s.survey_date between v_report.date_from and v_report.date_to
        and pr.status <> 'cancelado'
        and pr.license_status = 'internal_review'
    )
    or exists (
      select 1
      from public.surveys s
      join public.frame_paint_metrics fpm on fpm.survey_id = s.id
      join public.processing_runs pr on pr.id = fpm.run_id
      where s.org_id = v_report.org_id
        and s.route_id = v_report.route_id
        and s.direction = v_report.direction
        and s.survey_date between v_report.date_from and v_report.date_to
        and pr.status <> 'cancelado'
        and fpm.license_status = 'internal_review'
    )
  ) into v_has_internal_review;

  if v_has_internal_review then
    raise exception 'No se puede emitir como versión final un informe que incluye resultados de un modelo en revisión de licencia (internal_review)';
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

create or replace function public.set_run_license_status(
  p_run_id uuid,
  p_license_status text
)
returns public.processing_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid;
  v_run public.processing_runs%rowtype;
  v_is_admin boolean;
  v_updated public.processing_runs%rowtype;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Debés iniciar sesión para modificar el estado de licencia';
  end if;

  if p_license_status not in ('internal_review', 'verified') then
    raise exception 'Estado de licencia inválido: %', p_license_status;
  end if;

  select * into v_run
  from public.processing_runs
  where id = p_run_id
  for update;

  if not found then
    raise exception 'Corrida no encontrada';
  end if;

  select exists (
    select 1
    from public.organization_members om
    where om.org_id = v_run.org_id
      and om.user_id = v_uid
      and om.role = 'admin'
  ) into v_is_admin;

  if not v_is_admin then
    raise exception 'Solo un administrador de la organización puede cambiar el estado de licencia';
  end if;

  if v_run.is_simulated or v_run.model_name = 'mock' then
    raise exception 'No se puede cambiar el estado de licencia de una corrida simulada';
  end if;

  update public.processing_runs
  set license_status = p_license_status
  where id = v_run.id
  returning * into v_updated;

  return v_updated;
end;
$$;

revoke all on function public.set_run_license_status(uuid, text) from public, anon;
grant execute on function public.set_run_license_status(uuid, text) to authenticated, service_role;
