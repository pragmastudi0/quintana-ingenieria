import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Deterioros que esperan revisión, con la misma regla que la bandeja de Revisión: sin
 * decisión del profesional y de un análisis real (no simulado) que está en revisión.
 * Los de análisis cancelados, reprocesados o simulados no se cuentan: no aparecen en la
 * bandeja, así que el contador del menú y el de Inicio tampoco deben sumarlos.
 */
export async function fetchPendingReview(
  supabase: SupabaseClient,
  orgId: string,
): Promise<{ total: number; bySurvey: Map<string, number> }> {
  const bySurvey = new Map<string, number>();
  const { data: runs } = await supabase
    .from("processing_runs")
    .select("id")
    .eq("org_id", orgId)
    .eq("status", "revision_pendiente")
    .eq("is_simulated", false);
  const runIds = ((runs ?? []) as Array<{ id: string }>).map((r) => r.id);
  if (runIds.length === 0) return { total: 0, bySurvey };

  const { data: pending } = await supabase
    .from("observations_with_status")
    .select("survey_id")
    .eq("org_id", orgId)
    .eq("validation_status", "detectado_por_ia")
    .in("run_id", runIds);
  let total = 0;
  for (const r of (pending ?? []) as Array<{ survey_id: string }>) {
    bySurvey.set(r.survey_id, (bySurvey.get(r.survey_id) ?? 0) + 1);
    total += 1;
  }
  return { total, bySurvey };
}
