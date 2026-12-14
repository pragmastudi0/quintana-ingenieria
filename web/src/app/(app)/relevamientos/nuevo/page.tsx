import { redirect } from "next/navigation";
import { BatchUploadWorkspace } from "@/components/BatchUploadWorkspace";
import { NewSurveyForm } from "@/components/NewSurveyForm";
import { PageHeader } from "@/components/ui/PageHeader";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { canManageCatalogAndReports, canOperate } from "@/lib/roles";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Nuevo relevamiento: asistente de 4 pasos o, con ?lote=1, carga de varios recorridos a la vez. */
export default async function NewSurveyPage({ searchParams }: { searchParams?: Promise<{ lote?: string }> }) {
  if (!isSupabaseConfigured()) redirect("/panel");

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { active } = await getActiveOrgForPage(supabase, user.id);
  if (!active) redirect("/panel");
  if (!canOperate(active.role)) redirect("/relevamientos");
  const batch = (await searchParams)?.lote === "1";

  const { data: routes } = await supabase
    .from("routes")
    .select("id, code, name")
    .eq("org_id", active.org_id)
    .order("code", { ascending: true });

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title={batch ? "Cargar varios recorridos" : "Nuevo relevamiento"}
        back={batch ? { href: "/relevamientos/nuevo", label: "Un solo recorrido" } : { href: "/relevamientos", label: "Relevamientos" }}
      />
      {batch ? (
        <BatchUploadWorkspace
          orgId={active.org_id}
          orgName={active.org_name}
          routes={routes ?? []}
          canCreateRoutes={canManageCatalogAndReports(active.role)}
        />
      ) : (
        <NewSurveyForm orgId={active.org_id} orgName={active.org_name} routes={routes ?? []} />
      )}
    </div>
  );
}
