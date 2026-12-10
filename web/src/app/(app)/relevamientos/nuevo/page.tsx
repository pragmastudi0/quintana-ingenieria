import Link from "next/link";
import { redirect } from "next/navigation";
import { NewSurveyForm } from "@/components/NewSurveyForm";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function NewSurveyPage() {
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

  // Auditoría B-10: organización activa elegida por el usuario.
  const { active } = await getActiveOrgForPage(supabase, user.id);
  const org = active ? { id: active.org_id, name: active.org_name } : null;
  if (!org) {
    redirect("/panel");
  }

  const { data: routes } = await supabase
    .from("routes")
    .select("id, code, name")
    .eq("org_id", org.id)
    .order("code", { ascending: true });

  return (
    <div className="min-h-screen bg-[#F8F7F4]">
      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-6 py-4">
          <div className="text-sm text-[#526066]">
            <Link href="/panel" className="hover:text-[#0F3D4C]">
              Panel
            </Link>{" "}
            /{" "}
            <Link href="/relevamientos" className="hover:text-[#0F3D4C]">
              Relevamientos
            </Link>{" "}
            / <span className="font-medium text-[#162328]">Nuevo</span>
          </div>
          <div className="flex items-center gap-4">
            <Link
              href="/relevamientos/lote"
              className="text-xs font-medium text-[#0F3D4C] hover:underline"
            >
              ¿Tenés varios videos y GPX? Carga en lote →
            </Link>
            <span className="text-xs text-[#526066]">{user.email}</span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-8">
        <NewSurveyForm
          orgId={org.id}
          orgName={org.name}
          routes={routes ?? []}
        />
      </main>
    </div>
  );
}
