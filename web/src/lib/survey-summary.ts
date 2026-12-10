/** Cifras del resumen de un relevamiento (pestaña Resumen de la ficha). */

export const REVIEW_COUNTS_EVENT = "qi:review-counts";

export interface ReviewCounts {
  total: number;
  reviewed: number;
  pending: number;
}

const REVIEWED = new Set(["confirmado", "corregido", "rechazado"]);

export function reviewCounts(observations: Array<{ validation_status: string }>): ReviewCounts {
  let reviewed = 0;
  let pending = 0;
  for (const o of observations) {
    if (REVIEWED.has(o.validation_status)) reviewed += 1;
    else if (o.validation_status === "detectado_por_ia") pending += 1;
  }
  return { total: observations.length, reviewed, pending };
}

/** Largo del recorrido en km sobre la traza GPS (fórmula del haversine). */
export function trackLengthKm(track: { coordinates: number[][] } | null | undefined): number | null {
  const pts = track?.coordinates ?? [];
  if (pts.length < 2) return null;
  const R = 6371.0088;
  const rad = (d: number) => (d * Math.PI) / 180;
  let km = 0;
  for (let i = 1; i < pts.length; i += 1) {
    const [lon1, lat1] = pts[i - 1];
    const [lon2, lat2] = pts[i];
    const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
    km += 2 * R * Math.asin(Math.sqrt(a));
  }
  return km;
}
