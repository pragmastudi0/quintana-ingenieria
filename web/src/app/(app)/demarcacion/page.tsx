import { PageHeader } from "@/components/ui/PageHeader";
import { redirect } from "next/navigation";
import { MarkingWorksWorkspace } from "@/components/MarkingWorksWorkspace";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { createClient } from "@/lib/supabase/server";
import type { MarkingWorkStatusRow } from "@/lib/warranties";

export const dynamic = "force-dynamic";

export default async function DemarcacionPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  // Auditoría B-10: organización activa elegida por el usuario.
  const { active } = await getActiveOrgForPage(supabase, user.id);
  const orgId = active?.org_id ?? "";

  const { data: routes } = await supabase
    .from("routes")
    .select("id, code, name")
    .eq("org_id", orgId)
    .order("code", { ascending: true });

  const { data: works } = await supabase
    .from("marking_works_status_view")
    .select("*")
    .eq("org_id", orgId)
    .order("warranty_ends_at", { ascending: true });

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Demarcación" subtitle="Trabajos de pintura de la ruta y sus garantías." />
        {orgId ? (
          <MarkingWorksWorkspace
            orgId={orgId}
            routes={routes ?? []}
            works={(works ?? []) as MarkingWorkStatusRow[]}
          />
        ) : (
          <div className="rounded-[var(--radius-md)] border border-warn/30 bg-warn-soft p-4 text-sm text-warn">
            Tu usuario no tiene permisos internos de organización para administrar
            trabajos de demarcación.
          </div>
        )}
    </div>
  );
}
