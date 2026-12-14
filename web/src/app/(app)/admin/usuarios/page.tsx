import { redirect } from "next/navigation";
import { MembersTable, type MemberRow } from "@/components/admin/MembersTable";
import { PageHeader } from "@/components/ui/PageHeader";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function UsuariosPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { active } = await getActiveOrgForPage(supabase, user.id);
  const isAdmin = active?.role === "admin";
  let members: MemberRow[] = [];
  if (active && isAdmin) {
    const { data } = await supabase
      .from("organization_members")
      .select("user_id, role, created_at")
      .eq("org_id", active.org_id)
      .order("created_at");
    members = (data ?? []) as MemberRow[];
  }
  return (
    <div className="space-y-6">
      <PageHeader title="Usuarios" subtitle={active?.org_name} />
      {isAdmin ? (
        <MembersTable members={members} currentUserId={user.id} currentEmail={user.email ?? ""} />
      ) : (
        <p className="rounded-[var(--radius-md)] border border-warn/30 bg-warn-soft p-4 text-sm text-warn">
          Solo un administrador puede ver esta sección.
        </p>
      )}
    </div>
  );
}
