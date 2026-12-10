import { createClient as createSupabaseClient } from "@supabase/supabase-js";

/**
 * Cliente con service_role, SOLO para route handlers del servidor (auditoría C-01).
 * Se usa para escribir el PDF emitido en survey-reports y llamar a emit_report con el
 * actor ya verificado. Nunca importar desde componentes de cliente.
 */
export function createAdminClient() {
  if (typeof window !== "undefined") {
    throw new Error("createAdminClient solo puede usarse en el servidor");
  }
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    throw new Error(
      "Falta SUPABASE_SERVICE_ROLE_KEY (y SUPABASE_URL) en el entorno del servidor web para emitir informes.",
    );
  }
  return createSupabaseClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
