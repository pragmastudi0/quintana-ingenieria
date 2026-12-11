/**
 * Revisión de muchas detecciones: bandejas por confianza, zonas y revisión por kilómetro.
 * Solo agrupa y ordena para mirar; cada decisión se registra por detección en la base.
 */

export interface ConfidenceTiers {
  high: number;
  low: number;
  high_source: "calculado" | "por_defecto";
  low_source: "calculado" | "por_defecto";
  high_n: number | null;
  high_rate: number | null;
  low_n: number | null;
  low_rate: number | null;
  validations_count: number;
  min_validations: number;
  target_high: number;
  target_low: number;
}

export const DEFAULT_TIERS: ConfidenceTiers = {
  high: 0.5,
  low: 0.35,
  high_source: "por_defecto",
  low_source: "por_defecto",
  high_n: null,
  high_rate: null,
  low_n: null,
  low_rate: null,
  validations_count: 0,
  min_validations: 30,
  target_high: 0.9,
  target_low: 0.5,
};

export const DEFAULT_ZONE_MAX_GAP_M = 15;

export type TierKey = "alta" | "media" | "baja";

export interface ReviewObservation {
  id: string;
  confidence: number;
  chainage_km: number | null;
  effective_class_code: string;
  effective_class_label: string;
  validation_status: string;
  lat: number | null;
  lon: number | null;
}

/** Clases que se cambian con las teclas 1–4 en la revisión rápida (D00, D10, D20, D40). */
export const QUICK_CLASS_KEYS: Array<{ key: string; code: string; rdd: string }> = [
  { key: "1", code: "fisura_longitudinal", rdd: "D00" },
  { key: "2", code: "fisura_transversal", rdd: "D10" },
  { key: "3", code: "piel_de_cocodrilo", rdd: "D20" },
  { key: "4", code: "bache", rdd: "D40" },
];

export function normalizeTiers(raw: unknown): ConfidenceTiers {
  if (!raw || typeof raw !== "object") return DEFAULT_TIERS;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, d: number | null) =>
    v === null || v === undefined || Number.isNaN(Number(v)) ? d : Number(v);
  const high = num(r.high, null);
  const low = num(r.low, null);
  if (high === null || low === null) return DEFAULT_TIERS;
  return {
    high,
    low,
    high_source: r.high_source === "calculado" ? "calculado" : "por_defecto",
    low_source: r.low_source === "calculado" ? "calculado" : "por_defecto",
    high_n: num(r.high_n, null),
    high_rate: num(r.high_rate, null),
    low_n: num(r.low_n, null),
    low_rate: num(r.low_rate, null),
    validations_count: num(r.validations_count, 0) ?? 0,
    min_validations: num(r.min_validations, 30) ?? 30,
    target_high: num(r.target_high, 0.9) ?? 0.9,
    target_low: num(r.target_low, 0.5) ?? 0.5,
  };
}

export function tierOf(confidence: number, tiers: ConfidenceTiers): TierKey {
  const c = Number(confidence);
  if (c >= tiers.high) return "alta";
  if (c >= tiers.low) return "media";
  return "baja";
}

export function isPending(o: Pick<ReviewObservation, "validation_status">): boolean {
  return o.validation_status === "detectado_por_ia";
}

export function trayCounts(
  rows: ReviewObservation[],
  tiers: ConfidenceTiers,
): Record<TierKey, number> {
  const out: Record<TierKey, number> = { alta: 0, media: 0, baja: 0 };
  for (const o of rows) if (isPending(o)) out[tierOf(o.confidence, tiers)] += 1;
  return out;
}

const fmt2 = (n: number) => n.toFixed(2).replace(".", ",");
const pct = (n: number) => `${Math.round(n * 100)} %`;

export function explainTiers(t: ConfidenceTiers): string[] {
  const lines: string[] = [];
  if (t.high_source === "calculado" && t.high_n !== null && t.high_rate !== null) {
    lines.push(
      `Alta: desde ${fmt2(t.high)}. Entre las ${t.high_n} validaciones con esa confianza o más, el ${pct(t.high_rate)} fue confirmado (objetivo: ${pct(t.target_high)}).`,
    );
  } else {
    lines.push(
      `Alta: desde ${fmt2(t.high)}, valor por defecto. Hay ${t.validations_count} validaciones en la organización y hacen falta (mínimo ${t.min_validations}) con al menos ${pct(t.target_high)} confirmadas para calcularlo.`,
    );
  }
  if (t.low_source === "calculado" && t.low_n !== null && t.low_rate !== null) {
    lines.push(
      `Baja: por debajo de ${fmt2(t.low)}. Desde ahí hacia arriba (${t.low_n} validaciones) se confirmó el ${pct(t.low_rate)}; por debajo, menos de la mitad.`,
    );
  } else {
    lines.push(
      `Baja: por debajo de ${fmt2(t.low)}, valor por defecto (todavía no hay datos suficientes para calcular dónde se confirma menos de la mitad).`,
    );
  }
  lines.push(
    "Se usan las validaciones de procesamientos reales de la empresa; «No revisado» no cuenta. Cada vez que validás, el cálculo mejora.",
  );
  return lines;
}

export interface ProposedZone {
  key: string;
  classCode: string;
  classLabel: string;
  observationIds: string[];
  kmStart: number;
  kmEnd: number;
}

/** Detecciones pendientes de la misma clase, a menos de maxGapM metros entre consecutivas. */
export function proposeZones(rows: ReviewObservation[], maxGapM = DEFAULT_ZONE_MAX_GAP_M): ProposedZone[] {
  const byClass = new Map<string, ReviewObservation[]>();
  for (const o of rows) {
    if (!isPending(o) || o.chainage_km === null || o.chainage_km === undefined) continue;
    const list = byClass.get(o.effective_class_code) ?? [];
    list.push(o);
    byClass.set(o.effective_class_code, list);
  }
  const zones: ProposedZone[] = [];
  const flush = (group: ReviewObservation[]) => {
    if (group.length < 2) return;
    zones.push({
      key: group.map((g) => g.id).join("|"),
      classCode: group[0].effective_class_code,
      classLabel: group[0].effective_class_label,
      observationIds: group.map((g) => g.id),
      kmStart: Number(group[0].chainage_km),
      kmEnd: Number(group[group.length - 1].chainage_km),
    });
  };
  for (const list of byClass.values()) {
    list.sort((a, b) => Number(a.chainage_km) - Number(b.chainage_km));
    let group: ReviewObservation[] = [];
    for (const o of list) {
      const prev = group[group.length - 1];
      if (prev && (Number(o.chainage_km) - Number(prev.chainage_km)) * 1000 >= maxGapM) {
        flush(group);
        group = [];
      }
      group.push(o);
    }
    flush(group);
  }
  return zones.sort((a, b) => a.kmStart - b.kmStart);
}

/** Inicio, medio, fin y la de mayor confianza (sin repetir). */
export function representativeIds(zoneRows: ReviewObservation[]): string[] {
  const sorted = [...zoneRows].sort((a, b) => Number(a.chainage_km) - Number(b.chainage_km));
  if (sorted.length === 0) return [];
  const best = [...sorted].sort((a, b) => Number(b.confidence) - Number(a.confidence))[0];
  const picks = [sorted[0], sorted[Math.floor((sorted.length - 1) / 2)], sorted[sorted.length - 1], best];
  const out: string[] = [];
  for (const p of picks) if (!out.includes(p.id)) out.push(p.id);
  return out;
}

export interface KmBucket {
  km: number;
  pending: number;
  total: number;
  lat: number | null;
  lon: number | null;
}

export function kmBuckets(rows: ReviewObservation[]): KmBucket[] {
  const map = new Map<number, { pending: number; total: number; lats: number[]; lons: number[] }>();
  for (const o of rows) {
    if (o.chainage_km === null || o.chainage_km === undefined) continue;
    const km = Math.floor(Number(o.chainage_km) + 1e-9);
    const b = map.get(km) ?? { pending: 0, total: 0, lats: [], lons: [] };
    b.total += 1;
    if (isPending(o)) b.pending += 1;
    if (o.lat !== null && o.lon !== null) {
      b.lats.push(Number(o.lat));
      b.lons.push(Number(o.lon));
    }
    map.set(km, b);
  }
  const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([km, b]) => ({ km, pending: b.pending, total: b.total, lat: avg(b.lats), lon: avg(b.lons) }));
}

/** Color del km según pendientes: verde sin pendientes, ámbar algunos, rojo muchos. */
export function pendingColor(pending: number, maxPending: number): string {
  if (pending === 0) return "#16a34a";
  if (maxPending <= 0) return "#f59e0b";
  return pending / maxPending > 0.5 ? "#dc2626" : "#f59e0b";
}

export function formatKm(km: number | null): string {
  if (km === null || km === undefined) return "sin progresiva";
  return `km ${Number(km).toFixed(3).replace(".", ",")}`;
}

export function kmMarkerFeatures(buckets: KmBucket[], selectedKm: number | null) {
  const max = Math.max(0, ...buckets.map((b) => b.pending));
  return {
    type: "FeatureCollection" as const,
    features: buckets
      .filter((b) => b.lat !== null && b.lon !== null)
      .map((b) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [b.lon as number, b.lat as number] },
        properties: {
          km: b.km,
          pending: b.pending,
          color: pendingColor(b.pending, max),
          label: `km ${b.km} · ${b.pending}`,
          isSelected: selectedKm === b.km ? 1 : 0,
        },
      })),
  };
}
