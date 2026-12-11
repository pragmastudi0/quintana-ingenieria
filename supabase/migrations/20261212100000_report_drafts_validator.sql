-- Rediseño UX §7.4 (decisión del 2026-12-11): el ingeniero (validator) crea y edita
-- borradores de informe. Emitir (emit_report, solo servidor y admin), compartir
-- (share_report_with_email, solo admin) y borrar siguen siendo del admin.
-- El estado no es una columna escribible por el cliente (grants de la tanda 1), así que
-- todo lo que crea el ingeniero nace y queda como borrador.

drop policy if exists reports_insert_admin on public.reports;
drop policy if exists reports_insert_drafts on public.reports;
create policy reports_insert_drafts on public.reports for insert to authenticated
  with check (
    public.user_has_role(reports.org_id, array['admin', 'validator'])
    and reports.status = 'borrador'
    and exists (select 1 from public.routes r where r.id = reports.route_id and r.org_id = reports.org_id)
    and (reports.marking_work_id is null
         or exists (select 1 from public.marking_works w where w.id = reports.marking_work_id and w.org_id = reports.org_id))
  );

drop policy if exists reports_update_admin on public.reports;
drop policy if exists reports_update_drafts on public.reports;
create policy reports_update_drafts on public.reports for update to authenticated
  using (
    public.user_has_role(org_id, array['admin'])
    or (public.user_has_role(org_id, array['validator']) and status = 'borrador')
  )
  with check (
    (
      public.user_has_role(reports.org_id, array['admin'])
      or (public.user_has_role(reports.org_id, array['validator']) and reports.status = 'borrador')
    )
    and exists (select 1 from public.routes r where r.id = reports.route_id and r.org_id = reports.org_id)
    and (reports.marking_work_id is null
         or exists (select 1 from public.marking_works w where w.id = reports.marking_work_id and w.org_id = reports.org_id))
  );
