-- Auditoría 2026-12-10 — Tanda 4, B-05: aprobar la licencia de una corrida exige un motivo
-- (al menos 10 caracteres) y deja un evento con quién, cuándo y por qué.

drop function public.set_run_license_status(uuid, text);

create function public.set_run_license_status(
  p_run_id uuid,
  p_license_status text,
  p_reason text
)
returns public.processing_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid;
  v_email text;
  v_reason text;
  v_run public.processing_runs%rowtype;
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

  if not exists (
    select 1
    from public.organization_members om
    where om.org_id = v_run.org_id
      and om.user_id = v_uid
      and om.role = 'admin'
  ) then
    raise exception 'Solo un administrador de la organización puede cambiar el estado de licencia';
  end if;

  v_reason := btrim(coalesce(p_reason, ''));
  if char_length(v_reason) < 10 then
    raise exception 'Indicá el motivo del cambio de licencia (al menos 10 caracteres)';
  end if;

  if v_run.is_simulated or v_run.model_name = 'mock' then
    raise exception 'No se puede cambiar el estado de licencia de una corrida simulada';
  end if;

  update public.processing_runs
  set license_status = p_license_status
  where id = v_run.id
  returning * into v_updated;

  select u.email into v_email from auth.users u where u.id = v_uid;

  insert into public.processing_events (
    org_id, run_id, job_id, from_status, to_status, message, metadata
  )
  values (
    v_run.org_id,
    v_run.id,
    null,
    v_run.status,
    v_run.status,
    'Licencia del modelo: ' || v_run.license_status || ' → ' || p_license_status || '. Motivo: ' || v_reason,
    jsonb_build_object(
      'kind', 'license_status_change',
      'from_license', v_run.license_status,
      'to_license', p_license_status,
      'reason', v_reason,
      'actor_id', v_uid,
      'actor_email', v_email
    )
  );

  return v_updated;
end;
$$;

revoke all on function public.set_run_license_status(uuid, text, text) from public, anon;
grant execute on function public.set_run_license_status(uuid, text, text) to authenticated, service_role;
