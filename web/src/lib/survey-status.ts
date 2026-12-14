/**
 * Estado simple de un relevamiento para el usuario (docs/UX_REDISENO.md §4.4). Se deriva de
 * lo que ya existe (videos y procesamientos); no cambia nada en la base.
 */
export type SimpleStatusKey =
  | "borrador"
  | "subiendo"
  | "procesando"
  | "listo_para_revisar"
  | "terminado"
  | "con_problemas";

export interface SimpleStatus {
  key: SimpleStatusKey;
  label: string;
  tone: "ok" | "warn" | "danger" | "neutral";
  hint: string | null;
}

const IN_PROGRESS = new Set(["video_recibido", "archivo_validado", "en_cola", "procesando", "analisis_geoespacial"]);
const PROBLEM = new Set(["error_recuperable", "cancelado", "paso_no_implementado"]);

const S = (key: SimpleStatusKey, label: string, tone: SimpleStatus["tone"], hint: string | null = null): SimpleStatus => ({ key, label, tone, hint });

export function simpleSurveyStatus({
  videos,
  runs,
}: {
  videos: Array<{ upload_status: string }>;
  runs: Array<{ status: string; created_at: string }>;
}): SimpleStatus {
  const latest = [...runs].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (latest) {
    if (latest.status === "finalizado") return S("terminado", "Terminado", "ok");
    if (latest.status === "revision_pendiente") return S("listo_para_revisar", "Listo para revisar", "warn");
    if (IN_PROGRESS.has(latest.status)) return S("procesando", "Procesando", "warn");
    if (PROBLEM.has(latest.status))
      return S("con_problemas", "Con problemas", "danger", latest.status === "cancelado" ? "El procesamiento se canceló. Podés volver a procesarlo." : "El procesamiento no pudo terminar. Podés volver a procesarlo.");
  }
  if (videos.some((v) => v.upload_status === "uploading")) return S("subiendo", "Subiendo", "warn");
  if (videos.length > 0 && videos.every((v) => v.upload_status === "failed"))
    return S("con_problemas", "Con problemas", "danger", "La carga del video falló. Volvé a elegir el video para reintentar.");
  if (videos.some((v) => v.upload_status === "uploaded")) return S("borrador", "Sin procesar", "neutral", "Faltan pasos para procesarlo.");
  return S("borrador", "Borrador", "neutral", "Todavía no tiene video.");
}
