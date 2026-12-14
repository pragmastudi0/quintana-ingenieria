/**
 * Índice de condición por tramo (0–100 por deducción, estilo PCI simplificado). Solo usa
 * observaciones validadas. Fórmula y pesos documentados en config/indice-condicion.json.
 */
import config from "@/config/indice-condicion.json";

export const INDEX_CONFIG = config as {
  peso_clase: Record<string, number>;
  peso_severidad: { baja: number; media: number; alta: number; sin_asignar: number };
  metros_por_punto_extension: number;
  tope_factor_extension: number;
  extension_minima_m: number;
  categorias: { bueno_desde: number; regular_desde: number };
};

export interface IndexObservation {
  id: string;
  chainage_km: number | null;
  chainage_start_km: number | null;
  chainage_end_km: number | null;
  effective_class_code: string;
  effective_severity: string | null;
  validation_status: string;
}

export type IndexCategory = "bueno" | "regular" | "malo";

export interface SegmentIndex {
  segmentKmStart: number;
  segmentKmEnd: number;
  count: number;
  deduction: number;
  index: number;
  category: IndexCategory;
  /** Hay observaciones sin severidad asignada (cuentan como baja). */
  partial: boolean;
  /** Metros de fisura por cada 100 m (con las medidas estimadas disponibles), o null. */
  crackMetersPer100m: number | null;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const CRACKS = new Set(["fisura_longitudinal", "fisura_transversal"]);

export function deductionFor(o: IndexObservation): number {
  const c = INDEX_CONFIG;
  const classW = c.peso_clase[o.effective_class_code] ?? 0;
  const sev = (o.effective_severity ?? "sin_asignar") as keyof typeof c.peso_severidad;
  const sevW = c.peso_severidad[sev] ?? c.peso_severidad.sin_asignar;
  const ext =
    o.chainage_start_km !== null && o.chainage_end_km !== null
      ? Math.abs(Number(o.chainage_end_km) - Number(o.chainage_start_km)) * 1000
      : 0;
  const extM = Math.max(c.extension_minima_m, ext);
  const factor = Math.min(c.tope_factor_extension, 1 + extM / c.metros_por_punto_extension);
  return classW * sevW * factor;
}

export function categoryFor(index: number): IndexCategory {
  if (index >= INDEX_CONFIG.categorias.bueno_desde) return "bueno";
  if (index >= INDEX_CONFIG.categorias.regular_desde) return "regular";
  return "malo";
}

export const INDEX_CATEGORY_LABELS: Record<IndexCategory, string> = {
  bueno: "Bueno",
  regular: "Regular",
  malo: "Malo",
};

export function computeConditionIndex(
  rows: IndexObservation[],
  segmentLengthM = 100,
  measuresById: Record<string, { largo_m?: number | null }> = {},
): SegmentIndex[] {
  const stepKm = segmentLengthM / 1000;
  const bins = new Map<number, IndexObservation[]>();
  for (const o of rows) {
    if (o.validation_status !== "confirmado" && o.validation_status !== "corregido") continue;
    if (o.chainage_km === null || o.chainage_km === undefined) continue;
    const start = Number((Math.floor((Number(o.chainage_km) + 1e-9) / stepKm) * stepKm).toFixed(3));
    const list = bins.get(start) ?? [];
    list.push(o);
    bins.set(start, list);
  }
  return [...bins.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([start, list]) => {
      const deduction = round1(list.reduce((s, o) => s + deductionFor(o), 0));
      const index = round1(Math.max(0, 100 - deduction));
      const cracks = list
        .filter((o) => CRACKS.has(o.effective_class_code))
        .map((o) => measuresById[o.id]?.largo_m)
        .filter((v): v is number => typeof v === "number");
      return {
        segmentKmStart: start,
        segmentKmEnd: Number((start + stepKm).toFixed(3)),
        count: list.length,
        deduction,
        index,
        category: categoryFor(index),
        partial: list.some((o) => !o.effective_severity),
        crackMetersPer100m: cracks.length ? (cracks.reduce((s, v) => s + v, 0) * 100) / segmentLengthM : null,
      };
    });
}
