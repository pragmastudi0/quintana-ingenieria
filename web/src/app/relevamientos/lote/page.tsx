import Link from "next/link";
import { redirect } from "next/navigation";
import { BatchUploadWorkspace } from "@/components/BatchUploadWorkspace";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { canManageCatalogAndReports, getOrgRole } from "@/lib/roles";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function BatchUploadPage() {
  if (!isSupabaseConfigured()) {
    redirect("/panel");
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: organizations } = await supabase
    .from("organizations")
    .select("id, name")
    .order("created_at", { ascending: true });

  const org = organizations?.[0];
  if (!org) {
    redirect("/panel");
  }

  const role = await getOrgRole(supabase, user.id, org.id);

  const { data: routes } = await supabase
    .from("routes")
    .select("id, code, name")
    .eq("org_id", org.id)
    .order("code", { ascending: true });

  return (
    <div className="min-h-screen bg-[#F8F7F4]">
      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div className="text-sm text-[#526066]">
            <Link href="/panel" className="hover:text-[#0F3D4C]">
              Panel
            </Link>{" "}
            /{" "}
            <Link href="/relevamientos" className="hover:text-[#0F3D4C]">
              Relevamientos
            </Link>{" "}
            / <span className="font-medium text-[#162328]">Carga en lote</span>
          </div>
          <span className="text-xs text-[#526066]">{user.email}</span>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        <BatchUploadWorkspace
          orgId={org.id}
          orgName={org.name}
          routes={routes ?? []}
          canCreateRoutes={canManageCatalogAndReports(role)}
        />
      </main>
    </div>
  );
}
