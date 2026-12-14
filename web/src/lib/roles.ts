/**
 * Matriz de roles (auditoría A-03, decisión del usuario 2026-12-10). La base de datos la
 * aplica con user_has_role(); la interfaz solo oculta lo que el rol no puede hacer.
 */
export type OrgRole = "admin" | "validator" | "operator" | "viewer" | "client_reader";

export const canOperate = (role: string | null | undefined) =>
  role === "admin" || role === "validator" || role === "operator";
export const canValidate = (role: string | null | undefined) =>
  role === "admin" || role === "validator";
export const canManageCatalogAndReports = (role: string | null | undefined) => role === "admin";
/** Rediseño UX §7.4: admin e ingeniero crean y editan borradores de informe. */
export const canEditReportDrafts = (role: string | null | undefined) =>
  role === "admin" || role === "validator";
/** Emitir y compartir informes: solo admin. */
export const canEmitReports = (role: string | null | undefined) => role === "admin";

interface MembershipQueryClient {
  from: (table: "organization_members") => {
    select: (cols: string) => {
      eq: (col: string, v: string) => {
        eq: (col: string, v: string) => {
          maybeSingle: () => PromiseLike<{ data: unknown }>;
        };
      };
    };
  };
}

/** Rol del usuario en una organización concreta (no la primera membresía). */
export async function getOrgRole(
  supabase: unknown,
  userId: string,
  orgId: string,
): Promise<OrgRole | null> {
  const client = supabase as MembershipQueryClient;
  const { data } = await client
    .from("organization_members")
    .select("role")
    .eq("user_id", userId)
    .eq("org_id", orgId)
    .maybeSingle();
  return ((data as { role?: OrgRole } | null)?.role ?? null) as OrgRole | null;
}
