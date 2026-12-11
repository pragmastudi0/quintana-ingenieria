import { canEditReportDrafts } from "@/lib/roles";
import { ButtonLink } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { redirect } from "next/navigation";
import {
  ReportsListClient,
  type ReportSummaryRow,
} from "@/components/ReportsListClient";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function InformesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  // Auditoría B-10: organización activa elegida por el usuario.
  const { active: activeMembership } = await getActiveOrgForPage(supabase, user.id);
  const isClientReader = activeMembership?.role === "client_reader";
  const canManage = activeMembership?.role === "admin";
  const orgId = activeMembership?.org_id ?? "";

  const { data: routes } = isClientReader
    ? { data: [] }
    : await supabase.from("routes").select("id, code, name").eq("org_id", orgId).order("code");

  const { data: markingWorks } = isClientReader
    ? { data: [] }
    : await supabase
        .from("marking_works")
        .select(
          "id, route_id, direction, marking_type, km_from, km_to, executed_at, warranty_ends_at",
        )
        .eq("org_id", orgId)
        .order("executed_at", { ascending: false });

  // El lector del comitente ve los informes compartidos con él (RLS); el resto, los de su
  // organización activa.
  const reportsQuery = supabase
    .from("reports")
    .select(
      "id, route_id, direction, marking_work_id, date_from, date_to, title, client_name, status, version_number, contains_simulated, pdf_sha256, emitted_at, created_at",
    );
  const { data: reports } = await (isClientReader
    ? reportsQuery
    : reportsQuery.eq("org_id", orgId)
  ).order("created_at", { ascending: false });

  const routeMap = new Map(
    (routes ?? []).map((r) => [r.id, `${r.code} · ${r.name}`]),
  );

  const enrichedReports: ReportSummaryRow[] = (reports ?? []).map((r) => ({
    ...(r as ReportSummaryRow),
    route_label: routeMap.get(r.route_id),
  }));

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Informes" subtitle="Informes técnicos para el comitente, con huella digital verificable." actions={<ButtonLink href="/verificar" variant="secondary">Verificar un archivo</ButtonLink>} />
        <ReportsListClient
          orgId={orgId}
          isClientReader={isClientReader}
          canManage={canManage}
          canCreateDraft={canEditReportDrafts(activeMembership?.role)}
          routes={routes ?? []}
          markingWorks={markingWorks ?? []}
          reports={enrichedReports}
        />
    </div>
  );
}
