import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ReportsListClient,
  type ReportSummaryRow,
} from "@/components/ReportsListClient";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { PILOT_WARNING_BANNER } from "@/lib/domain";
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
    <div className="min-h-screen bg-[#F8F7F4]">
      <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-900">
        {PILOT_WARNING_BANNER}
      </div>

      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Evidencia técnica ante comitente
            </p>
            <h1 className="text-xl font-semibold text-[#162328]">
              Informes técnicos defendibles
            </h1>
          </div>
          <div className="flex gap-2">
            <Link
              href="/verificar"
              className="rounded-lg border border-[#C9C4B8] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#F1EFE9]"
            >
              Verificar SHA-256
            </Link>
            <Link
              href="/panel"
              className="rounded-lg border border-[#C9C4B8] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#F1EFE9]"
            >
              ← Panel
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        <ReportsListClient
          orgId={orgId}
          isClientReader={isClientReader}
          canManage={canManage}
          routes={routes ?? []}
          markingWorks={markingWorks ?? []}
          reports={enrichedReports}
        />
      </main>
    </div>
  );
}
