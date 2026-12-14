import { AppNav } from "@/components/shell/AppNav";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { ROLE_LABELS } from "@/lib/nav";
import { canValidate } from "@/lib/roles";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

/**
 * Marco de la aplicación (docs/UX_REDISENO.md §3.1): barra lateral fija en escritorio,
 * colapsada en tablet y barra inferior en el celular. Sin sesión (p. ej. «Acerca de»
 * pública), solo el contenido.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  if (!isSupabaseConfigured()) return <>{children}</>;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">{children}</main>;
  }

  const { active, memberships } = await getActiveOrgForPage(supabase, user.id);
  const role = active?.role ?? null;

  let pendingCount = 0;
  if (active && canValidate(role)) {
    const { count } = await supabase
      .from("observations_with_status")
      .select("id", { count: "exact", head: true })
      .eq("org_id", active.org_id)
      .eq("validation_status", "detectado_por_ia");
    pendingCount = count ?? 0;
  }

  return (
    <div className="min-h-screen">
      <AppNav
        role={role}
        pendingCount={pendingCount}
        userLabel={user.email ?? ""}
        roleLabel={role ? (ROLE_LABELS[role] ?? role) : ""}
        orgName={active?.org_name ?? ""}
        memberships={memberships}
        activeOrgId={active?.org_id ?? null}
      />
      <div className="pb-20 md:pb-0 md:pl-16 lg:pl-60">
        <main id="contenido" className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
