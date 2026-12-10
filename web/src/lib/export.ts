import { SUGGESTED_SEVERITY_LABEL } from "@/lib/domain";
export interface ObservationBbox {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
}

export interface ObservationMapRow {
  id: string;
  org_id: string;
  survey_id: string;
  video_id: string;
  run_id: string;
  frame_id: string;
  detection_index: number;
  indicator_group: string;
  class_code: string;
  class_label: string;
  proposed_severity: string | null;
  confidence: number;
  bbox: ObservationBbox;
  metrics: Record<string, unknown> | null;
  chainage_km: number | null;
  chainage_is_estimated: boolean;
  position_confidence: string;
  observed_at: string | null;
  model_name: string;
  model_version: string;
  created_at: string;
  is_simulated: boolean;
  license_status: string;
  validation_status: string;
  effective_class_code: string;
  effective_class_label: string;
  effective_severity: string | null;
  technical_note: string | null;
  validated_by: string | null;
  validated_at: string | null;
  frame_storage_path: string;
  frame_width: number | null;
  frame_height: number | null;
  timestamp_ms: number;
  survey_timestamp_ms: number;
  lat: number | null;
  lon: number | null;
  validation_method?: string | null;
  zone_id?: string | null;
}

export interface ObservationValidationRow {
  id: string;
  observation_id: string;
  decision: string;
  validated_class_code: string | null;
  validated_severity: string | null;
  technical_note: string | null;
  validated_by: string;
  validated_at: string;
  method?: string | null;
  zone_id?: string | null;
}

export interface TrackLineGeoJson {
  type: "LineString";
  coordinates: number[][];
}

// Auditoría M-04: una celda de texto que empieza con = + - @ (o tab / retorno) se abre como
// fórmula en Excel o Sheets. Se antepone un apóstrofo. Los números (p. ej. latitudes
// negativas) no se tocan.
const FORMULA_PREFIX = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

export function neutralizeCsvFormula(str: string): string {
  return FORMULA_PREFIX.test(str) && !PLAIN_NUMBER.test(str) ? `'${str}` : str;
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const str = neutralizeCsvFormula(String(value));
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const VALIDATION_STATUS_LABELS: Record<string, string> = {
  detectado_por_ia: "Detectado por IA",
  confirmado: "Confirmado",
  corregido: "Corregido",
  rechazado: "Rechazado",
  no_revisado: "No revisado",
};

/** Cómo se registró cada validación (trazabilidad). */
export const VALIDATION_METHOD_LABELS: Record<string, string> = {
  individual: "Individual",
  grilla: "Grilla",
  zona: "Zona",
  cierre: "Cierre de revisión",
};

/**
 * Severidad elegida por el validador (M-11). Solo existe si la observación fue confirmada o
 * corregida; si no, la única severidad es la sugerida por el modelo, que se exporta aparte.
 */
function validatedSeverity(row: ObservationMapRow): string | null {
  return row.validation_status === "confirmado" || row.validation_status === "corregido"
    ? row.effective_severity
    : null;
}

export function observationsToCsv(rows: ObservationMapRow[]): string {
  const headers = [
    "id",
    "run_id",
    "clase_ia",
    "clase_efectiva",
    "estado_validacion",
    "severidad_sugerida_modelo",
    "aviso_severidad_sugerida",
    "severidad_validada",
    "confianza",
    "progresiva_estimada_km",
    "progresiva_es_estimada",
    "confianza_espacial",
    "latitud",
    "longitud",
    "timestamp_ms",
    "modelo",
    "version_modelo",
    "es_simulado",
    "observado_en",
    "validado_en",
    "nota_tecnica",
  ];

  const lines = [headers.join(",")];
  for (const row of rows) {
    const cells = [
      row.id,
      row.run_id,
      row.class_code,
      row.effective_class_code,
      row.validation_status,
      row.proposed_severity ?? "",
      row.proposed_severity ? SUGGESTED_SEVERITY_LABEL : "",
      validatedSeverity(row) ?? "",
      Number(row.confidence).toFixed(4),
      row.chainage_km !== null ? Number(row.chainage_km).toFixed(3) : "",
      row.chainage_is_estimated ? "true" : "false",
      row.position_confidence,
      row.lat !== null ? Number(row.lat).toFixed(7) : "",
      row.lon !== null ? Number(row.lon).toFixed(7) : "",
      row.timestamp_ms,
      row.model_name,
      row.model_version,
      row.is_simulated ? "true" : "false",
      row.observed_at ?? "",
      row.validated_at ?? "",
      row.technical_note ?? "",
    ];
    lines.push(cells.map(escapeCsvCell).join(","));
  }

  return lines.join("\n");
}

export function observationsToGeoJson(
  rows: ObservationMapRow[],
  trackGeoJson?: TrackLineGeoJson | null,
) {
  const features: Array<Record<string, unknown>> = [];

  if (
    trackGeoJson &&
    trackGeoJson.type === "LineString" &&
    Array.isArray(trackGeoJson.coordinates) &&
    trackGeoJson.coordinates.length >= 2
  ) {
    features.push({
      type: "Feature",
      geometry: trackGeoJson,
      properties: {
        feature_type: "survey_track",
      },
    });
  }

  for (const row of rows) {
    if (row.lat === null || row.lon === null) continue;
    features.push({
      type: "Feature",
      id: row.id,
      geometry: {
        type: "Point",
        coordinates: [row.lon, row.lat],
      },
      properties: {
        feature_type: "observation",
        id: row.id,
        run_id: row.run_id,
        class_code: row.class_code,
        effective_class_code: row.effective_class_code,
        effective_class_label: row.effective_class_label,
        validation_status: row.validation_status,
        suggested_severity: row.proposed_severity,
        suggested_severity_note: row.proposed_severity ? SUGGESTED_SEVERITY_LABEL : null,
        validated_severity: validatedSeverity(row),
        confidence: Number(row.confidence),
        chainage_km: row.chainage_km,
        chainage_is_estimated: row.chainage_is_estimated,
        position_confidence: row.position_confidence,
        model_name: row.model_name,
        model_version: row.model_version,
        is_simulated: row.is_simulated,
        observed_at: row.observed_at,
        validated_at: row.validated_at,
        technical_note: row.technical_note,
      },
    });
  }

  return {
    type: "FeatureCollection",
    features,
  };
}
