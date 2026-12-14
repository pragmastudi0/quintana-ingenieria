/**
 * Organización activa (auditoría B-10): el usuario la elige y queda en una cookie. Las
 * páginas toman de ahí el rol y la organización en vez de usar la primera membresía.
 * La cookie solo elige entre organizaciones de las que el usuario ya es miembro; los datos
 * los sigue protegiendo RLS.
 */
import type { OrgRole } from "@/lib/roles";

export const ACTIVE_ORG_COOKIE = "vial_active_org";

export interface ActiveMembership {
  org_id: string;
  role: OrgRole | string;
  org_name: string;
}

export function pickActiveMembership(
  memberships: ActiveMembership[],
  cookieOrgId: string | null | undefined,
): ActiveMembership | null {
  if (memberships.length === 0) return null;
  return memberships.find((m) => m.org_id === cookieOrgId) ?? memberships[0];
}

interface MembershipRow {
  org_id: string;
  role: string;
  organizations?: { name?: string | null } | { name?: string | null }[] | null;
}

interface MembershipsClient {
  from: (table: "organization_members") => {
    select: (cols: string) => {
      eq: (col: string, v: string) => PromiseLike<{ data: unknown }>;
    };
  };
}

function orgName(row: MembershipRow): string {
  const rel = Array.isArray(row.organizations) ? row.organizations[0] : row.organizations;
  return rel?.name ?? "";
}

/** Membresías del usuario (ordenadas por nombre) y la activa según la cookie. */
export async function getActiveOrg(
  supabase: unknown,
  userId: string,
  cookieOrgId: string | null | undefined,
): Promise<{ active: ActiveMembership | null; memberships: ActiveMembership[] }> {
  const client = supabase as MembershipsClient;
  const { data } = await client
    .from("organization_members")
    .select("org_id, role, organizations(name)")
    .eq("user_id", userId);
  const memberships = ((data as MembershipRow[] | null) ?? [])
    .map((row) => ({ org_id: row.org_id, role: row.role, org_name: orgName(row) }))
    .sort((a, b) => a.org_name.localeCompare(b.org_name) || a.org_id.localeCompare(b.org_id));
  return { active: pickActiveMembership(memberships, cookieOrgId), memberships };
}
