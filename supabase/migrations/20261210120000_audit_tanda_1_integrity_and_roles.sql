-- Auditoría 2026-12-10 — Tanda 1: integridad y seguridad.
-- Hallazgos: C-01, C-02, A-01, A-02, A-03, A-10 (parte SQL), M-01, M-02, M-03 (parte SQL), M-05,
--            B-01, B-02, B-03, B-13, N-01 (subconsultas tautológicas en políticas), N-02 (corridas directas).
--
-- Matriz de roles (decisión del usuario, 2026-12-10):
--   viewer                      → solo lectura interna.
--   operator                    → relevamientos, subidas, mojones de referencia, procesamiento.
--   validator                   → lo anterior + validar observaciones.
--   admin                       → todo + catálogo (rutas, mojones de ruta, obras), informes, compartir, licencias.
--   client_reader               → solo informes emitidos compartidos con su usuario.

-- =====================================================================
-- 1. Rol del usuario en una organización
-- =====================================================================
create or replace function public.user_has_role(p_org_id uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.organization_members m
    where m.org_id = p_org_id
      and m.user_id = auth.uid()
      and m.role = any (p_roles)
  );
$$;

-- =====================================================================
-- 2. Políticas de escritura por rol, con la organización de la fila referenciada
--    calificada (N-01: `r.org_id = org_id` resolvía a la propia columna de r).
-- =====================================================================

-- routes (catálogo: admin)
drop policy if exists routes_insert_org on public.routes;
drop policy if exists routes_update_org on public.routes;
create policy routes_insert_admin on public.routes for insert to authenticated
  with check (public.user_has_role(org_id, array['admin']));
create policy routes_update_admin on public.routes for update to authenticated
  using (public.user_has_role(org_id, array['admin']))
  with check (public.user_has_role(org_id, array['admin']));

-- route_milestones (catálogo: admin)
drop policy if exists route_milestones_insert_org on public.route_milestones;
drop policy if exists route_milestones_update_org on public.route_milestones;
drop policy if exists route_milestones_delete_org on public.route_milestones;
create policy route_milestones_insert_admin on public.route_milestones for insert to authenticated
  with check (
    public.user_has_role(route_milestones.org_id, array['admin'])
    and exists (select 1 from public.routes r where r.id = route_milestones.route_id and r.org_id = route_milestones.org_id)
  );
create policy route_milestones_update_admin on public.route_milestones for update to authenticated
  using (public.user_has_role(org_id, array['admin']))
  with check (
    public.user_has_role(route_milestones.org_id, array['admin'])
    and exists (select 1 from public.routes r where r.id = route_milestones.route_id and r.org_id = route_milestones.org_id)
  );
create policy route_milestones_delete_admin on public.route_milestones for delete to authenticated
  using (public.user_has_role(org_id, array['admin']));

-- marking_works y survey_marking_works (catálogo: admin)
drop policy if exists marking_works_insert_org on public.marking_works;
drop policy if exists marking_works_update_org on public.marking_works;
drop policy if exists marking_works_delete_org on public.marking_works;
create policy marking_works_insert_admin on public.marking_works for insert to authenticated
  with check (
    public.user_has_role(marking_works.org_id, array['admin'])
    and exists (select 1 from public.routes r where r.id = marking_works.route_id and r.org_id = marking_works.org_id)
  );
create policy marking_works_update_admin on public.marking_works for update to authenticated
  using (public.user_has_role(org_id, array['admin']))
  with check (
    public.user_has_role(marking_works.org_id, array['admin'])
    and exists (select 1 from public.routes r where r.id = marking_works.route_id and r.org_id = marking_works.org_id)
  );
create policy marking_works_delete_admin on public.marking_works for delete to authenticated
  using (public.user_has_role(org_id, array['admin']));

drop policy if exists survey_marking_works_insert_org on public.survey_marking_works;
drop policy if exists survey_marking_works_delete_org on public.survey_marking_works;
create policy survey_marking_works_insert_admin on public.survey_marking_works for insert to authenticated
  with check (
    public.user_has_role(survey_marking_works.org_id, array['admin'])
    and exists (select 1 from public.surveys s where s.id = survey_marking_works.survey_id and s.org_id = survey_marking_works.org_id)
    and exists (select 1 from public.marking_works w where w.id = survey_marking_works.marking_work_id and w.org_id = survey_marking_works.org_id)
  );
create policy survey_marking_works_delete_admin on public.survey_marking_works for delete to authenticated
  using (public.user_has_role(org_id, array['admin']));

-- surveys (operación: admin, validator, operator)
drop policy if exists surveys_insert_org on public.surveys;
drop policy if exists surveys_update_org on public.surveys;
create policy surveys_insert_writer on public.surveys for insert to authenticated
  with check (
    public.user_has_role(surveys.org_id, array['admin', 'validator', 'operator'])
    and exists (select 1 from public.routes r where r.id = surveys.route_id and r.org_id = surveys.org_id)
  );
create policy surveys_update_writer on public.surveys for update to authenticated
  using (public.user_has_role(org_id, array['admin', 'validator', 'operator']))
  with check (
    public.user_has_role(surveys.org_id, array['admin', 'validator', 'operator'])
    and exists (select 1 from public.routes r where r.id = surveys.route_id and r.org_id = surveys.org_id)
  );

-- survey_videos (operación) + A-01: grants por columna
drop policy if exists survey_videos_insert_org on public.survey_videos;
drop policy if exists survey_videos_update_org on public.survey_videos;
create policy survey_videos_insert_writer on public.survey_videos for insert to authenticated
  with check (
    public.user_has_role(survey_videos.org_id, array['admin', 'validator', 'operator'])
    and exists (select 1 from public.surveys s where s.id = survey_videos.survey_id and s.org_id = survey_videos.org_id)
    and upload_status = 'uploading'
  );
create policy survey_videos_update_writer on public.survey_videos for update to authenticated
  using (public.user_has_role(org_id, array['admin', 'validator', 'operator']))
  with check (public.user_has_role(org_id, array['admin', 'validator', 'operator']));

revoke insert, update on public.survey_videos from authenticated, anon;
grant insert (id, org_id, survey_id, chapter_index, recording_group_id, storage_bucket, storage_path,
              original_filename, file_size_bytes, mime_type, upload_status, uploaded_by)
  on public.survey_videos to authenticated;
grant update (upload_status) on public.survey_videos to authenticated;

-- N-02: las corridas solo se crean por RPC (start_survey_processing / reprocess_survey_video)
drop policy if exists processing_runs_insert_org on public.processing_runs;
revoke insert, update, delete on public.processing_runs from authenticated, anon;

-- dataset y evaluaciones (operación interna, sin viewer)
drop policy if exists dataset_versions_insert_org on public.dataset_versions;
drop policy if exists dataset_items_insert_org on public.dataset_items;
drop policy if exists model_evaluations_insert_org on public.model_evaluations;
create policy dataset_versions_insert_writer on public.dataset_versions for insert to authenticated
  with check (public.user_has_role(org_id, array['admin', 'validator', 'operator']));
create policy dataset_items_insert_writer on public.dataset_items for insert to authenticated
  with check (
    public.user_has_role(dataset_items.org_id, array['admin', 'validator', 'operator'])
    and exists (select 1 from public.dataset_versions dv where dv.id = dataset_items.dataset_version_id and dv.org_id = dataset_items.org_id)
  );
create policy model_evaluations_insert_writer on public.model_evaluations for insert to authenticated
  with check (
    public.user_has_role(model_evaluations.org_id, array['admin', 'validator', 'operator'])
    and exists (select 1 from public.dataset_versions dv where dv.id = model_evaluations.dataset_version_id and dv.org_id = model_evaluations.org_id)
  );

-- =====================================================================
-- 3. A-02: validaciones solo por RPC, con hora y autor del servidor
-- =====================================================================
drop policy if exists observation_validations_insert_org on public.observation_validations;
revoke insert, update, delete on public.observation_validations from authenticated, anon;

create or replace function public.force_server_validation_fields()
returns trigger
language plpgsql
as $$
begin
  -- La vista observations_with_status ordena por validated_at: debe ser siempre hora del servidor.
  new.validated_at := clock_timestamp();
  if auth.uid() is not null then
    new.validated_by := auth.uid();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_observation_validations_server_fields on public.observation_validations;
create trigger trg_observation_validations_server_fields
before insert on public.observation_validations
for each row execute function public.force_server_validation_fields();

-- =====================================================================
-- 4. C-01 / M-02: informes
-- =====================================================================
drop policy if exists reports_insert_internal on public.reports;
drop policy if exists reports_update_internal on public.reports;
drop policy if exists reports_delete_internal on public.reports;
drop policy if exists reports_select_internal_or_shared on public.reports;

create policy reports_select_internal_or_shared on public.reports for select to authenticated
  using (
    org_id in (select public.user_org_ids())
    or (
      status = 'emitido'
      and exists (select 1 from public.report_shares rs where rs.report_id = reports.id and rs.user_id = auth.uid())
    )
  );
create policy reports_insert_admin on public.reports for insert to authenticated
  with check (
    public.user_has_role(reports.org_id, array['admin'])
    and exists (select 1 from public.routes r where r.id = reports.route_id and r.org_id = reports.org_id)
    and (reports.marking_work_id is null
         or exists (select 1 from public.marking_works w where w.id = reports.marking_work_id and w.org_id = reports.org_id))
  );
create policy reports_update_admin on public.reports for update to authenticated
  using (public.user_has_role(org_id, array['admin']))
  with check (
    public.user_has_role(reports.org_id, array['admin'])
    and exists (select 1 from public.routes r where r.id = reports.route_id and r.org_id = reports.org_id)
    and (reports.marking_work_id is null
         or exists (select 1 from public.marking_works w where w.id = reports.marking_work_id and w.org_id = reports.org_id))
  );
create policy reports_delete_admin on public.reports for delete to authenticated
  using (public.user_has_role(org_id, array['admin']));

-- Columnas que el cliente puede escribir: solo el contenido editable del borrador.
revoke insert, update on public.reports from authenticated, anon;
grant insert (id, org_id, route_id, direction, marking_work_id, date_from, date_to, title, client_name, scope_text, created_by)
  on public.reports to authenticated;
grant update (route_id, direction, marking_work_id, date_from, date_to, title, client_name, scope_text)
  on public.reports to authenticated;

-- Compartir: solo por RPC (que exige informe emitido); el admin puede dejar de compartir.
drop policy if exists report_shares_insert_internal on public.report_shares;
drop policy if exists report_shares_delete_internal on public.report_shares;
revoke insert, update on public.report_shares from authenticated, anon;
create policy report_shares_delete_admin on public.report_shares for delete to authenticated
  using (public.user_has_role(org_id, array['admin']));

-- Emisión solo dentro de emit_report (marca de sesión transaccional).
create or replace function public.guard_report_emission()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'emitido'
     and (tg_op = 'INSERT' or old.status is distinct from 'emitido')
     and coalesce(current_setting('app.emit_report_id', true), '') <> new.id::text then
    raise exception 'Los informes solo se emiten mediante emit_report (servidor)';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_reports_emission_guard on public.reports;
create trigger trg_reports_emission_guard
before insert or update on public.reports
for each row execute function public.guard_report_emission();

drop function if exists public.emit_report(uuid, text, text, jsonb);

create or replace function public.emit_report(
  p_report_id uuid,
  p_actor uuid,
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
  v_report public.reports%rowtype;
  v_next_version integer;
  v_expected_path text;
  v_has_sim boolean;
  v_has_internal_review boolean;
  v_updated public.reports%rowtype;
begin
  select * into v_report from public.reports where id = p_report_id for update;
  if not found then
    raise exception 'Informe no encontrado';
  end if;

  if p_actor is null or not exists (
    select 1 from public.organization_members m
    where m.org_id = v_report.org_id and m.user_id = p_actor and m.role = 'admin'
  ) then
    raise exception 'Solo un administrador de la organización puede emitir informes';
  end if;

  if v_report.status = 'emitido' then
    raise exception 'El informe ya fue emitido y es inmutable';
  end if;

  -- contains_simulated se calcula en el servidor; la columna solo la escriben roles de servidor.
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
        and pr.is_simulated
    )
    or exists (
      select 1
      from public.surveys s
      join public.paint_segment_aggregates psa on psa.survey_id = s.id
      where s.org_id = v_report.org_id
        and s.route_id = v_report.route_id
        and s.direction = v_report.direction
        and s.survey_date between v_report.date_from and v_report.date_to
        and psa.is_simulated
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

  -- Cada versión tiene su propia ruta, escrita por el servidor (service_role) en survey-reports.
  v_expected_path := v_report.org_id::text || '/' || v_report.id::text || '/v' || v_next_version::text || '.pdf';
  if p_pdf_storage_path is distinct from v_expected_path then
    raise exception 'Ruta de PDF inválida: se esperaba %', v_expected_path;
  end if;

  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'survey-reports' and o.name = v_expected_path
  ) then
    raise exception 'El PDF del informe no existe en Storage (%)', v_expected_path;
  end if;

  perform set_config('app.emit_report_id', v_report.id::text, true);

  update public.reports
  set
    status = 'emitido',
    version_number = v_next_version,
    contains_simulated = false,
    pdf_storage_path = v_expected_path,
    pdf_sha256 = lower(p_pdf_sha256),
    snapshot = coalesce(p_snapshot, '{}'::jsonb),
    emitted_by = p_actor,
    emitted_at = now()
  where id = v_report.id
  returning * into v_updated;

  perform set_config('app.emit_report_id', '', true);

  return v_updated;
end;
$$;

revoke all on function public.emit_report(uuid, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.emit_report(uuid, uuid, text, text, jsonb) to service_role;

-- M-02: compartir solo informes emitidos, solo admin, mensaje genérico (sin enumerar emails).
create or replace function public.share_report_with_email(p_report_id uuid, p_email text)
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
    and public.user_has_role(org_id, array['admin']);

  if not found or v_report.status <> 'emitido' then
    raise exception 'No se pudo compartir el informe';
  end if;

  select id into v_target_user_id
  from auth.users
  where lower(email) = lower(btrim(p_email))
  limit 1;

  if v_target_user_id is null then
    raise exception 'No se pudo compartir el informe';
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

-- El comitente solo lee PDFs de informes emitidos que le compartieron.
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
        and r.status = 'emitido'
        and rs.user_id = auth.uid()
    )
  );
$$;

-- =====================================================================
-- 5. C-02 / B-02 / B-03: Storage sin sobrescritura
-- =====================================================================
drop policy if exists survey_storage_update_org on storage.objects;
drop policy if exists survey_reports_update on storage.objects;
drop policy if exists survey_reports_insert on storage.objects;  -- los PDF los escribe solo el servidor

drop policy if exists survey_storage_insert_org on storage.objects;
create policy survey_storage_insert_writer on storage.objects for insert to authenticated
  with check (
    bucket_id in ('survey-videos', 'survey-gps')
    and public.user_has_role(public.storage_object_org_id(name), array['admin', 'validator', 'operator'])
  );

drop policy if exists survey_frames_insert_org on storage.objects;
create policy survey_frames_insert_milestones on storage.objects for insert to authenticated
  with check (
    bucket_id = 'survey-frames'
    and public.user_has_role(public.storage_object_org_id(name), array['admin', 'validator', 'operator'])
    and (storage.foldername(name))[3] = 'milestones'
    and array_length(storage.foldername(name), 1) = 3
    and exists (
      select 1 from public.surveys s
      where s.id::text = (storage.foldername(name))[2]
        and s.org_id = public.storage_object_org_id(name)
    )
  );

-- B-03: sha del GPX registrado por el worker al descargarlo (solo servidor).
alter table public.surveys add column if not exists external_gps_sha256 text
  check (external_gps_sha256 is null or external_gps_sha256 ~ '^[0-9a-f]{64}$');
revoke insert (external_gps_sha256), update (external_gps_sha256) on public.surveys from authenticated, anon;
revoke insert, update on public.surveys from authenticated, anon;
grant insert (id, org_id, route_id, direction, survey_date, km_from, km_to, camera_model, gps_source,
              external_gps_path, gps_time_offset_seconds, quality_config, created_by)
  on public.surveys to authenticated;
grant update (route_id, direction, survey_date, km_from, km_to, camera_model, gps_source,
              external_gps_path, gps_time_offset_seconds, quality_config)
  on public.surveys to authenticated;

-- =====================================================================
-- 6. A-01: video original congelado una vez subido
-- =====================================================================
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

  if old.upload_status = 'uploaded' and (
       new.survey_id is distinct from old.survey_id
       or new.org_id is distinct from old.org_id
       or new.chapter_index is distinct from old.chapter_index
       or new.upload_status is distinct from old.upload_status
     ) then
    raise exception 'survey_videos es inmutable: relevamiento, organización, capítulo y estado quedan fijos una vez subido';
  end if;

  return new;
end;
$$;

-- =====================================================================
-- 7. M-01 / B-13: TRUNCATE y fotogramas de evidencia
-- =====================================================================
revoke truncate on all tables in schema public from anon, authenticated;
alter default privileges for role postgres in schema public revoke truncate on tables from anon, authenticated;

create or replace function public.prevent_evidence_truncate()
returns trigger
language plpgsql
as $$
begin
  raise exception 'TRUNCATE no permitido sobre la tabla de evidencia %', tg_table_name;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'observations', 'observation_validations', 'processing_events', 'survey_videos', 'reports', 'report_shares',
    'survey_reference_milestones', 'frame_chainage_versions', 'video_derivatives', 'dataset_versions',
    'dataset_items', 'model_evaluations', 'video_frames', 'survey_chainage_calibrations'
  ] loop
    execute format('drop trigger if exists trg_%s_no_truncate on public.%I', t, t);
    execute format(
      'create trigger trg_%s_no_truncate before truncate on public.%I for each statement execute function public.prevent_evidence_truncate()',
      t, t
    );
  end loop;
end;
$$;

create or replace function public.prevent_video_frame_mutation()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'video_frames es de solo inserción: no se permite eliminar fotogramas de evidencia';
  end if;
  if new.id is distinct from old.id
     or new.org_id is distinct from old.org_id
     or new.survey_id is distinct from old.survey_id
     or new.video_id is distinct from old.video_id
     or new.run_id is distinct from old.run_id
     or new.frame_index is distinct from old.frame_index
     or new.timestamp_ms is distinct from old.timestamp_ms
     or new.survey_timestamp_ms is distinct from old.survey_timestamp_ms
     or new.storage_path is distinct from old.storage_path
     or new.sha256 is distinct from old.sha256
     or new.file_size_bytes is distinct from old.file_size_bytes
     or new.captured_at is distinct from old.captured_at
     or (old.is_uploaded_evidence and not new.is_uploaded_evidence) then
    raise exception 'video_frames es de solo inserción: solo se puede marcar evidencia y recalcular la progresiva';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_video_frames_immutable on public.video_frames;
create trigger trg_video_frames_immutable
before update or delete on public.video_frames
for each row execute function public.prevent_video_frame_mutation();

-- =====================================================================
-- 8. Funciones existentes con chequeo de rol / organización (A-03, M-05)
-- =====================================================================
-- cancel_processing_run: chequeo de rol (A-03) / organización (M-05)
CREATE OR REPLACE FUNCTION public.cancel_processing_run(p_run_id uuid, p_reason text DEFAULT 'Cancelado por el usuario'::text)
 RETURNS processing_runs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_run public.processing_runs%rowtype;
  v_prev_status text;
begin
  select * into v_run
  from public.processing_runs
  where id = p_run_id
    and (auth.uid() is null or public.user_has_role(org_id, array['admin','validator','operator']))
  for update;

  if not found then
    raise exception 'Corrida no encontrada o sin permisos';
  end if;

  if v_run.status in ('finalizado', 'cancelado') then
    return v_run;
  end if;

  v_prev_status := v_run.status;

  update public.processing_runs
  set
    status = 'cancelado',
    completed_at = now()
  where id = v_run.id
  returning * into v_run;

  update public.processing_jobs
  set
    status = 'cancelled',
    locked_by = null,
    lease_expires_at = null,
    finished_at = now(),
    error_message = p_reason,
    updated_at = now()
  where run_id = v_run.id
    and status in ('queued', 'running');

  insert into public.processing_events (
    org_id,
    run_id,
    from_status,
    to_status,
    message,
    actor_id
  )
  values (
    v_run.org_id,
    v_run.id,
    v_prev_status,
    'cancelado',
    p_reason,
    auth.uid()
  );

  return v_run;
end;
$function$;

-- retry_processing_run: chequeo de rol (A-03) / organización (M-05)
CREATE OR REPLACE FUNCTION public.retry_processing_run(p_run_id uuid)
 RETURNS processing_runs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_run public.processing_runs%rowtype;
  v_requeued_count integer;
begin
  select * into v_run
  from public.processing_runs
  where id = p_run_id
    and (auth.uid() is null or public.user_has_role(org_id, array['admin','validator','operator']))
  for update;

  if not found then
    raise exception 'Corrida no encontrada o sin permisos';
  end if;

  if v_run.status <> 'error_recuperable' then
    raise exception 'Solo se pueden reintentar corridas en Error recuperable (actual: %)', v_run.status;
  end if;

  update public.processing_jobs
  set
    status = 'queued',
    attempts = 0,
    available_at = now(),
    locked_by = null,
    lease_expires_at = null,
    finished_at = null,
    error_message = null,
    progress_pct = 0,
    updated_at = now()
  where run_id = v_run.id
    and status = 'failed';

  get diagnostics v_requeued_count = row_count;

  if v_requeued_count = 0 then
    raise exception 'No hay trabajos fallidos para reintentar en la corrida %', v_run.id;
  end if;

  update public.processing_runs
  set
    status = 'en_cola',
    completed_at = null
  where id = v_run.id
  returning * into v_run;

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
    v_run.org_id,
    v_run.id,
    'error_recuperable',
    'en_cola',
    'Reintento manual solicitado sin duplicar tramos ya completados',
    jsonb_build_object('requeued_jobs', v_requeued_count),
    auth.uid()
  );

  return v_run;
end;
$function$;

-- reprocess_survey_video: chequeo de rol (A-03) / organización (M-05)
CREATE OR REPLACE FUNCTION public.reprocess_survey_video(p_video_id uuid, p_model_name text, p_model_version text, p_pipeline_version text DEFAULT '1.0'::text)
 RETURNS processing_runs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_video public.survey_videos%rowtype;
  v_run public.processing_runs%rowtype;
  v_run_key text;
  v_job_key text;
  v_license_status text;
begin
  select * into v_video
  from public.survey_videos
  where id = p_video_id
    and (auth.uid() is null or public.user_has_role(org_id, array['admin','validator','operator']));

  if not found then
    raise exception 'Video no encontrado o sin permisos';
  end if;

  if v_video.upload_status <> 'uploaded' then
    raise exception 'El video aún no terminó de subirse';
  end if;

  v_license_status := case
    when p_model_name = 'mock' then 'simulated'
    else 'internal_review'
  end;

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
    v_video.org_id,
    v_video.survey_id,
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
      v_video.org_id,
      v_run.id,
      v_video.id,
      'validate_video',
      0,
      0,
      v_video.duration_seconds,
      v_job_key,
      'queued',
      jsonb_build_object(
        'survey_id', v_video.survey_id,
        'chapter_index', v_video.chapter_index,
        'reprocess', true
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
      v_video.org_id,
      v_run.id,
      'video_recibido',
      'en_cola',
      'Reprocesamiento encolado con modelo ' || p_model_name || ' v' || p_model_version,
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

  return v_run;
end;
$function$;

-- start_survey_processing: chequeo de rol (A-03) / organización (M-05)
CREATE OR REPLACE FUNCTION public.start_survey_processing(p_survey_id uuid, p_model_name text DEFAULT 'mock'::text, p_model_version text DEFAULT '0.1.0'::text, p_pipeline_version text DEFAULT '1.0'::text)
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
  if auth.uid() is null then
    raise exception 'Debés iniciar sesión para iniciar el procesamiento';
  end if;

  select *
  into v_survey
  from public.surveys
  where id = p_survey_id
    and public.user_has_role(org_id, array['admin','validator','operator']);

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

-- save_survey_chainage_calibration: chequeo de rol (A-03) / organización (M-05)
CREATE OR REPLACE FUNCTION public.save_survey_chainage_calibration(p_survey_id uuid, p_direction text, p_milestones jsonb, p_correction_factor numeric DEFAULT 1.0, p_gps_time_offset_seconds numeric DEFAULT NULL::numeric, p_suggested_offset_seconds numeric DEFAULT NULL::numeric, p_sync_assumed_start boolean DEFAULT false, p_factor_tolerance numeric DEFAULT 0.05, p_route_diff_threshold_m numeric DEFAULT 50.0, p_warnings jsonb DEFAULT '[]'::jsonb, p_route_comparison jsonb DEFAULT NULL::jsonb, p_video_id uuid DEFAULT NULL::uuid, p_enqueue_recalculate boolean DEFAULT true)
 RETURNS survey_chainage_calibrations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
    and public.user_has_role(org_id, array['admin','validator','operator']);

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
$function$;

-- set_route_axis_geojson: chequeo de rol (A-03) / organización (M-05)
CREATE OR REPLACE FUNCTION public.set_route_axis_geojson(p_route_id uuid, p_geojson jsonb, p_off_route_threshold_m numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
    and public.user_has_role(org_id, array['admin']);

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
$function$;

-- upsert_route_milestone: chequeo de rol (A-03) / organización (M-05)
CREATE OR REPLACE FUNCTION public.upsert_route_milestone(p_route_id uuid, p_km numeric, p_lon double precision, p_lat double precision, p_label text DEFAULT NULL::text)
 RETURNS route_milestones
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
    and public.user_has_role(org_id, array['admin']);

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
$function$;

-- validate_observation: chequeo de rol (A-03) / organización (M-05)
CREATE OR REPLACE FUNCTION public.validate_observation(p_observation_id uuid, p_decision text, p_validated_class_code text DEFAULT NULL::text, p_validated_severity text DEFAULT NULL::text, p_technical_note text DEFAULT NULL::text)
 RETURNS observation_validations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid;
  v_obs public.observations%rowtype;
  v_run public.processing_runs%rowtype;
  v_validation public.observation_validations%rowtype;
  v_unvalidated_count integer;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Debés iniciar sesión para validar observaciones';
  end if;

  select * into v_obs
  from public.observations
  where id = p_observation_id
    and public.user_has_role(org_id, array['admin','validator']);

  if not found then
    raise exception 'Observación no encontrada o sin permisos';
  end if;

  if p_decision not in ('confirmado', 'corregido', 'rechazado') then
    raise exception 'Decisión de validación inválida: %', p_decision;
  end if;

  if p_decision = 'corregido' and (p_validated_class_code is null or btrim(p_validated_class_code) = '') then
    raise exception 'Debés indicar la clase corregida al marcar una observación como Corregido';
  end if;

  insert into public.observation_validations (
    org_id,
    observation_id,
    decision,
    validated_class_code,
    validated_severity,
    technical_note,
    validated_by,
    validated_at
  )
  values (
    v_obs.org_id,
    v_obs.id,
    p_decision,
    nullif(btrim(coalesce(p_validated_class_code, '')), ''),
    nullif(btrim(coalesce(p_validated_severity, '')), ''),
    nullif(btrim(coalesce(p_technical_note, '')), ''),
    v_uid,
    clock_timestamp()
  )
  returning * into v_validation;

  select * into v_run
  from public.processing_runs
  where id = v_obs.run_id
  for update;

  select count(*)::integer into v_unvalidated_count
  from public.observations o
  where o.run_id = v_obs.run_id
    and not exists (
      select 1
      from public.observation_validations ov
      where ov.observation_id = o.id
    );

  if v_unvalidated_count = 0 and v_run.status = 'revision_pendiente' then
    update public.processing_runs
    set
      status = 'finalizado',
      completed_at = now()
    where id = v_run.id;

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
      v_run.org_id,
      v_run.id,
      'revision_pendiente',
      'finalizado',
      'Todas las observaciones de la corrida fueron validadas',
      jsonb_build_object('last_observation_id', v_obs.id, 'decision', p_decision),
      v_uid
    );
  end if;

  return v_validation;
end;
$function$;

-- project_point_on_route: chequeo de rol (A-03) / organización (M-05)
CREATE OR REPLACE FUNCTION public.project_point_on_route(p_route_id uuid, p_lon double precision, p_lat double precision, p_heading_deg double precision DEFAULT NULL::double precision, p_max_distance_m double precision DEFAULT NULL::double precision)
 RETURNS TABLE(chainage_km numeric, position_confidence text, axis_distance_m numeric, is_off_route boolean, detected_direction text, axis_fraction double precision)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
  where id = p_route_id
    and (auth.uid() is null or org_id in (select public.user_org_ids()));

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
$function$;


-- B-03: si cambia el GPX vinculado, el sha anterior deja de valer (lo vuelve a registrar el worker).
create or replace function public.reset_gpx_sha_on_path_change()
returns trigger
language plpgsql
as $$
begin
  if new.external_gps_path is distinct from old.external_gps_path then
    new.external_gps_sha256 := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_surveys_reset_gpx_sha on public.surveys;
create trigger trg_surveys_reset_gpx_sha
before update of external_gps_path on public.surveys
for each row execute function public.reset_gpx_sha_on_path_change();

-- =====================================================================
-- 9. B-01: EXECUTE mínimo. Nada para public/anon salvo verify_evidence_hash;
--    authenticated conserva lo que ya tenía, menos las sync_* internas.
-- =====================================================================
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig,
           p.proname,
           has_function_privilege('authenticated', p.oid, 'execute') as auth_ok
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind in ('f', 'p')
  loop
    execute format('revoke execute on function %s from public, anon', r.sig);
    if r.proname in ('sync_marking_works_for_survey', 'sync_surveys_for_marking_work', 'emit_report') then
      execute format('revoke execute on function %s from authenticated', r.sig);
    elsif r.auth_ok then
      execute format('grant execute on function %s to authenticated', r.sig);
    end if;
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end;
$$;

grant execute on function public.user_has_role(uuid, text[]) to authenticated, service_role;
grant execute on function public.verify_evidence_hash(text) to anon, authenticated, service_role;

-- Funciones futuras: sin EXECUTE implícito para public.
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from public, anon;
