import { redirect } from "next/navigation";
import {
  LicenseApprovalClient,
  type LicenseHistoryEntry,
  type PendingLicenseRun,
} from "@/components/LicenseApprovalClient";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { createClient } from "@/lib/supabase/server";
import { ModelsTable, summarizeModels } from "@/components/admin/ModelsTable";
import { Card, CardTitle } from "@/components/ui/Card";
import { PageHeader } from "@/components/ui/PageHeader";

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

/** Modelos (solo lectura) y aprobación de licencias (auditoría B-05). Solo administradores. */
export default async function ModelosPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { active } = await getActiveOrgForPage(supabase, user.id);
  const isAdmin = active?.role === "admin";

  let runs: PendingLicenseRun[] = [];
  let models: ReturnType<typeof summarizeModels> = [];
  let history: LicenseHistoryEntry[] = [];
  if (active && isAdmin) {
    const { data: allRuns } = await supabase
      .from("processing_runs")
      .select("model_name, model_version, license_status, created_at")
      .eq("org_id", active.org_id)
      .neq("model_name", "mock");
    models = summarizeModels((allRuns ?? []) as Parameters<typeof summarizeModels>[0]);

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
    <div className="space-y-6">
      <PageHeader title="Modelos y licencias" subtitle={active?.org_name} />
      {isAdmin ? (
        <>
          <Card>
            <CardTitle>Modelos de detección usados</CardTitle>
            <div className="mt-3">
              <ModelsTable models={models} />
            </div>
          </Card>
          <Card>
            <CardTitle>Aprobación de licencias</CardTitle>
            <div className="mt-3">
              <LicenseApprovalClient runs={runs} history={history} />
            </div>
          </Card>
        </>
      ) : (
        <p className="rounded-[var(--radius-md)] border border-warn/30 bg-warn-soft p-4 text-sm text-warn">
          Solo un administrador puede ver esta sección.
        </p>
      )}
    </div>
  );
}
