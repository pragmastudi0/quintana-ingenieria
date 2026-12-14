-- Permisos de tabla explícitos para anon y authenticated.
--
-- El esquema se diseñó con mínimo privilegio: cada migración concede a authenticated
-- solo lo que el cliente necesita y el resto pasa por RPC o por el servidor. Eso
-- asumía que Postgres no concede nada por defecto en el esquema public. Las imágenes
-- de Supabase no se comportan igual: la 17.6 no concede SELECT/INSERT/UPDATE/DELETE
-- por defecto, pero la 17.12 (la que baja el CI con la CLI `latest`) sí los concede
-- a anon y authenticated. Con esa imagen la única barrera era RLS, y un UPDATE o
-- DELETE prohibido afectaba 0 filas en silencio en lugar de fallar con 42501.
--
-- Esta migración deja los permisos iguales en cualquier imagen: quita todo a anon y
-- authenticated en las tablas, vistas y secuencias de public y vuelve a conceder
-- exactamente lo que el resto de las migraciones define. También cambia los
-- privilegios por defecto para que una tabla nueva no nazca con permisos implícitos.
-- RLS no cambia.

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;

-- Solo lectura
grant select on
  public.organizations,
  public.organization_members,
  public.indicator_classes,
  public.processing_runs,
  public.processing_jobs,
  public.processing_events,
  public.video_frames,
  public.frame_detections,
  public.frame_chainage_versions,
  public.frame_paint_metrics,
  public.observations,
  public.observation_validations,
  public.observation_zones,
  public.observations_with_status,
  public.observations_map_view,
  public.marking_works_status_view,
  public.paint_segment_aggregates,
  public.severity_labels,
  public.survey_chainage_calibrations,
  public.survey_reference_milestones,
  public.video_derivatives
to authenticated;

-- Lectura y alta
grant select, insert on
  public.dataset_items,
  public.dataset_versions,
  public.model_evaluations
to authenticated;

-- Lectura, alta y edición
grant select, insert, update on public.routes to authenticated;

-- Lectura, alta, edición y baja
grant select, insert, update, delete on
  public.marking_works,
  public.route_milestones
to authenticated;

grant select, insert, delete on public.survey_marking_works to authenticated;

-- Lectura y baja (el alta y la edición van por RPC)
grant select, delete on public.report_shares to authenticated;

-- Columnas que el cliente puede escribir (tanda 1 de la auditoría y §7.4)
grant select on public.surveys to authenticated;
grant insert (
  id, org_id, route_id, direction, survey_date, km_from, km_to, camera_model,
  gps_source, external_gps_path, gps_time_offset_seconds, quality_config, created_by
) on public.surveys to authenticated;
grant update (
  route_id, direction, survey_date, km_from, km_to, camera_model,
  gps_source, external_gps_path, gps_time_offset_seconds, quality_config
) on public.surveys to authenticated;

grant select on public.survey_videos to authenticated;
grant insert (
  id, org_id, survey_id, recording_group_id, chapter_index, storage_bucket,
  storage_path, original_filename, mime_type, file_size_bytes, upload_status, uploaded_by
) on public.survey_videos to authenticated;
grant update (upload_status) on public.survey_videos to authenticated;

grant select, delete on public.reports to authenticated;
grant insert (
  id, org_id, route_id, marking_work_id, title, client_name, scope_text,
  direction, date_from, date_to, created_by
) on public.reports to authenticated;
grant update (
  route_id, marking_work_id, title, client_name, scope_text,
  direction, date_from, date_to
) on public.reports to authenticated;
