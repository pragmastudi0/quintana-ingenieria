import Link from "next/link";
import { redirect } from "next/navigation";
import { MarkingWorksWorkspace } from "@/components/MarkingWorksWorkspace";
import { PILOT_WARNING_BANNER } from "@/lib/domain";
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
    <div className="min-h-screen bg-[#F8F7F4]">
      <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-900">
        {PILOT_WARNING_BANNER}
      </div>

      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Trazabilidad de obra y garantías
            </p>
            <h1 className="text-xl font-semibold text-[#162328]">
              Trabajos de demarcación horizontal
            </h1>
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
        {orgId ? (
          <MarkingWorksWorkspace
            orgId={orgId}
            routes={routes ?? []}
            works={(works ?? []) as MarkingWorkStatusRow[]}
          />
        ) : (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
            Tu usuario no tiene permisos internos de organización para administrar
            trabajos de demarcación.
          </div>
        )}
      </main>
    </div>
  );
}
