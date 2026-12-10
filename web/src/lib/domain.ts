export const PILOT_WARNING_BANNER =
  "Modelo en prueba – resultados no validados";

export const SIMULATED_RESULT_BANNER =
  "Resultado simulado – no es una detección real";

export const PRODUCT_LIMITATIONS_TEXT =
  "Esta plataforma no mide profundidad de baches, IRI ni retrorreflexión reglamentaria (EN 1436). El estado de la demarcación es un índice visual de desgaste.";

export const DEFAULT_CAMERA_MODEL =
  "iPhone (Cámara nativa, 4K 30 fps, HDR apagado, lente 1×)";

export const DEFAULT_PAVEMENT_MODEL_NAME = "rfdetr-small-rdd2022";
export const DEFAULT_PAVEMENT_MODEL_VERSION = "0.1.0-rdd2022";

export const PROCESSING_STATUS_LABELS: Record<string, string> = {
  video_recibido: "Video recibido",
  archivo_validado: "Archivo validado",
  en_cola: "En cola",
  procesando: "Procesando",
  analisis_geoespacial: "Análisis geoespacial",
  revision_pendiente: "Revisión pendiente",
  finalizado: "Finalizado",
  error_recuperable: "Error recuperable",
  error_no_recuperable: "Error no recuperable",
  cancelado: "Cancelado",
  paso_no_implementado: "Paso no implementado todavía",
};

export const STAGE_1_ALLOWED_POSITION_CONFIDENCE = ["B", "C", "none"] as const;

export type Stage1PositionConfidence =
  (typeof STAGE_1_ALLOWED_POSITION_CONFIDENCE)[number];

export const CLASSIC_PAINT_LABEL =
  "Método clásico (umbral de color) – estimación visual";

export function formatPaintMethodLabel(
  modelName: string | null | undefined,
  isSimulated?: boolean,
): string {
  if (isSimulated || modelName === "mock") {
    return "Resultado simulado – estimación visual";
  }
  if (modelName === "classic_color_threshold") {
    return CLASSIC_PAINT_LABEL;
  }
  if (modelName) {
    return `${modelName} – estimación visual`;
  }
  return CLASSIC_PAINT_LABEL;
}

export function formatChainageLabel(
  km: number | null,
  isEstimated: boolean,
): string {
  if (km === null || Number.isNaN(km)) {
    return "Sin progresiva";
  }

  const formatted = km.toFixed(3).replace(".", ",");
  return isEstimated ? `km ${formatted} (estimada)` : `km ${formatted}`;
}

/**
 * M-11 (decisión del usuario, 2026-12-10): la severidad que propone el modelo se deriva de su
 * confianza. Se muestra solo como ayuda para validar, siempre con este rótulo, y nunca en el PDF.
 */
export const SUGGESTED_SEVERITY_LABEL =
  "Sugerida por el modelo según su confianza – no es una medición";
