import { cookies } from "next/headers";
import { ACTIVE_ORG_COOKIE, getActiveOrg } from "@/lib/active-org";

/** Organización activa del usuario en una página del servidor (auditoría B-10). */
export async function getActiveOrgForPage(supabase: unknown, userId: string) {
  const store = await cookies();
  return getActiveOrg(supabase, userId, store.get(ACTIVE_ORG_COOKIE)?.value ?? null);
}
