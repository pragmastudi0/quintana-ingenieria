import Link from "next/link";
import { redirect } from "next/navigation";
import {
  LicenseApprovalClient,
  type LicenseHistoryEntry,
  type PendingLicenseRun,
} from "@/components/LicenseApprovalClient";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { PILOT_WARNING_BANNER } from "@/lib/domain";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RunRow {
  id: string;
  model_name: string;
  model_version: string;
  created_at: string;
  surveys: { survey_date: string; routes: { code: string } | null } | null;
}

interface EventRow {
  id: string;
  run_id: string;
  created_at: string;
  metadata: Record<string, unknown> | null;
}

/** Aprobación de licencias de modelo (auditoría B-05). Solo administradores. */
export default async function LicenciasPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { active } = await getActiveOrgForPage(supabase, user.id);
  const isAdmin = active?.role === "admin";

  let runs: PendingLicenseRun[] = [];
  let history: LicenseHistoryEntry[] = [];
  if (active && isAdmin) {
    const { data: runRows } = await supabase
      .from("processing_runs")
      .select("id, model_name, model_version, created_at, surveys(survey_date, routes(code))")
      .eq("org_id", active.org_id)
      .eq("license_status", "internal_review")
      .neq("model_name", "mock")
      .order("created_at", { ascending: false });
    runs = ((runRows ?? []) as unknown as RunRow[]).map((r) => ({
      id: r.id,
      model_name: r.model_name,
      model_version: r.model_version,
      created_at: r.created_at,
      survey_label: `${r.surveys?.routes?.code ?? "Sin ruta"} · ${r.surveys?.survey_date ?? ""}`,
    }));

    const { data: eventRows } = await supabase
      .from("processing_events")
      .select("id, run_id, created_at, metadata")
      .eq("org_id", active.org_id)
      .eq("metadata->>kind", "license_status_change")
      .order("created_at", { ascending: false })
      .limit(50);
    history = ((eventRows ?? []) as EventRow[]).map((e) => ({
      id: e.id,
      run_id: e.run_id,
      created_at: e.created_at,
      actor_email: (e.metadata?.actor_email as string | undefined) ?? null,
      reason: String(e.metadata?.reason ?? ""),
      from_license: String(e.metadata?.from_license ?? ""),
      to_license: String(e.metadata?.to_license ?? ""),
    }));
  }

  return (
    <div className="min-h-screen bg-[#F8F7F4]">
      <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-900">
        {PILOT_WARNING_BANNER}
      </div>
      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Administración · {active?.org_name ?? "Sin organización"}
            </p>
            <h1 className="text-xl font-semibold text-[#162328]">Licencias de modelo</h1>
          </div>
          <Link
            href="/panel"
            className="rounded-lg border border-[#C9C4B8] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#F1EFE9]"
          >
            ← Volver al panel
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-6 py-8">
        {isAdmin ? (
          <LicenseApprovalClient runs={runs} history={history} />
        ) : (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
            Solo un administrador de la organización puede aprobar licencias de modelo.
          </div>
        )}
      </main>
    </div>
  );
}
