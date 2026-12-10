/**
 * Medidas estimadas de apoyo (solo con referencia confiable).
 *
 * Escala por fotograma: en la máscara de demarcación se buscan, fila por fila, la línea de eje
 * y la de borde del carril. Con al menos N filas con ambas líneas se ajusta una recta para cada
 * una (plano de la calzada visto en perspectiva): el ancho del carril en píxeles crece lineal
 * hacia abajo y se anula en el punto de fuga. Con el ancho estándar del carril (3,5 m,
 * configurable) se obtienen:
 *   - escala lateral en cada fila: px/m = ancho_px(fila) / ancho_m;
 *   - distancia a lo largo de la calzada: Z(fila) = f · ancho_m / ancho_px(fila), con f la
 *     distancia focal en px a partir del campo visual horizontal (configurable).
 * Todo es «estimado» y lleva margen de error. Prohibido: profundidad y ancho de fisura.
 */
import medidas from "@/config/medidas.json";

export interface MeasuresConfig {
  laneWidthM: number;
  laneWidthUncertaintyM: number;
  horizontalFovDeg: number;
  fovUncertaintyPct: number;
  minRowsWithBothLines: number;
  maxFitRmsPx: number;
}

export const MEASURES_CONFIG: MeasuresConfig = {
  laneWidthM: medidas.ancho_carril_m,
  laneWidthUncertaintyM: medidas.incertidumbre_ancho_carril_m,
  horizontalFovDeg: medidas.campo_visual_horizontal_grados,
  fovUncertaintyPct: medidas.incertidumbre_campo_visual_pct,
  minRowsWithBothLines: medidas.filas_minimas_con_ambas_lineas,
  maxFitRmsPx: medidas.error_maximo_ajuste_px,
};

const CLASS_BORDE = 1;
const CLASS_EJE = 2;

export interface LaneGeometry {
  vanishingRow: number;
  rows: number;
  rmsPx: number;
  minRow: number;
  maxRow: number;
  laneWidthAt: (maskRow: number) => number;
}

function fitLine(ys: number[], xs: number[]) {
  const n = ys.length;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i += 1) {
    sxy += (ys[i] - my) * (xs[i] - mx);
    syy += (ys[i] - my) ** 2;
  }
  const a = syy === 0 ? 0 : sxy / syy;
  const b = mx - a * my;
  const rms = Math.sqrt(ys.reduce((s, y, i) => s + (xs[i] - (a * y + b)) ** 2, 0) / n);
  return { a, b, rms };
}

const mean = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;

/** Ajusta las dos líneas del carril en la máscara; null si no hay referencia confiable. */
export function fitLaneGeometry(
  mask: Uint8Array,
  maskWidth: number,
  maskHeight: number,
  config: MeasuresConfig = MEASURES_CONFIG,
): LaneGeometry | null {
  const ys: number[] = [];
  const lefts: number[] = [];
  const rights: number[] = [];
  for (let y = 0; y < maskHeight; y += 1) {
    const eje: number[] = [];
    const borde: number[] = [];
    for (let x = 0; x < maskWidth; x += 1) {
      const v = mask[y * maskWidth + x];
      if (v === CLASS_EJE) eje.push(x);
      else if (v === CLASS_BORDE) borde.push(x);
    }
    if (eje.length === 0 || borde.length === 0) continue;
    const e = mean(eje);
    const right = borde.filter((x) => x > e);
    const left = borde.filter((x) => x < e);
    const other = right.length > 0 ? mean(right) : left.length > 0 ? mean(left) : null;
    if (other === null) continue;
    const xl = Math.min(e, other);
    const xr = Math.max(e, other);
    if (xr - xl < 2) continue;
    ys.push(y);
    lefts.push(xl);
    rights.push(xr);
  }
  if (ys.length < config.minRowsWithBothLines) return null;
  const l = fitLine(ys, lefts);
  const r = fitLine(ys, rights);
  const rms = Math.max(l.rms, r.rms);
  if (rms > config.maxFitRmsPx) return null;
  const slope = r.a - l.a;
  const intercept = r.b - l.b;
  if (slope <= 0) return null; // el carril tiene que ensancharse hacia abajo
  return {
    vanishingRow: -intercept / slope,
    rows: ys.length,
    rmsPx: rms,
    minRow: ys[0],
    maxRow: ys[ys.length - 1],
    laneWidthAt: (row: number) => slope * row + intercept,
  };
}

export interface MeasureItem {
  key: "diametro_m" | "largo_m" | "area_m2" | "porcentaje_carril";
  label: string;
  value: number;
  unit: "m" | "m²" | "%";
  marginPct: number;
}

export interface MeasuresResult {
  label: "estimado";
  reference: string;
  items: MeasureItem[];
}

export interface EstimateInput {
  classCode: string;
  bbox: { x?: number; y?: number; w?: number; h?: number; x1?: number; y1?: number; x2?: number; y2?: number };
  frame: { width: number; height: number };
  mask: Uint8Array;
  maskWidth: number;
  maskHeight: number;
  config?: MeasuresConfig;
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
const quad = (...xs: number[]) => Math.sqrt(xs.reduce((s, x) => s + x * x, 0));

export function estimateMeasures(input: EstimateInput): MeasuresResult | null {
  const config = input.config ?? MEASURES_CONFIG;
  if (!["bache", "fisura_longitudinal", "fisura_transversal", "piel_de_cocodrilo"].includes(input.classCode)) {
    return null;
  }
  const g = fitLaneGeometry(input.mask, input.maskWidth, input.maskHeight, config);
  if (!g) return null;

  const b = input.bbox ?? {};
  const x1 = b.x1 ?? b.x ?? 0;
  const y1 = b.y1 ?? b.y ?? 0;
  const x2 = b.x2 ?? (b.x !== undefined && b.w !== undefined ? b.x + b.w : x1);
  const y2 = b.y2 ?? (b.y !== undefined && b.h !== undefined ? b.y + b.h : y1);
  if (!(x2 > x1) || !(y2 > y1)) return null;

  const sx = input.frame.width / input.maskWidth;
  const sy = input.frame.height / input.maskHeight;
  const minRowMask = g.vanishingRow + 5; // lejos del punto de fuga la escala no es confiable
  if (y1 / sy < minRowMask) return null;

  const widthPx = (Y: number) => g.laneWidthAt(Y / sy) * sx;
  const W = config.laneWidthM;
  const yc = (y1 + y2) / 2;
  const pxPerM = widthPx(yc) / W;
  if (!(pxPerM > 0)) return null;

  const laneRel = (config.laneWidthUncertaintyM / W) * 100;
  const fitRel = (g.rmsPx / g.laneWidthAt(yc / sy)) * 100;
  const quantRel = (1 / g.laneWidthAt(yc / sy)) * 100;
  const lateralMargin = quad(laneRel, fitRel, quantRel);

  const f = input.frame.width / 2 / Math.tan(((config.horizontalFovDeg / 2) * Math.PI) / 180);
  const Z = (Y: number) => (f * W) / widthPx(Y);
  const longitudinalM = Z(y1) - Z(y2);
  const longMargin = quad(laneRel, config.fovUncertaintyPct, fitRel, quantRel);

  const lateralM = (x2 - x1) / pxPerM;
  const items: MeasureItem[] = [];
  if (input.classCode === "bache") {
    items.push({ key: "diametro_m", label: "Diámetro aproximado", value: round(lateralM, 2), unit: "m", marginPct: Math.ceil(lateralMargin) });
  } else if (input.classCode === "fisura_transversal") {
    items.push({ key: "largo_m", label: "Largo aproximado", value: round(lateralM, 2), unit: "m", marginPct: Math.ceil(lateralMargin) });
  } else if (input.classCode === "fisura_longitudinal") {
    if (!(longitudinalM > 0)) return null;
    items.push({ key: "largo_m", label: "Largo aproximado", value: round(longitudinalM, 2), unit: "m", marginPct: Math.ceil(longMargin) });
  } else if (input.classCode === "piel_de_cocodrilo") {
    if (!(longitudinalM > 0)) return null;
    items.push({
      key: "area_m2",
      label: "Área aproximada",
      value: round(lateralM * longitudinalM, 2),
      unit: "m²",
      marginPct: Math.ceil(quad(lateralMargin, longMargin)),
    });
    items.push({
      key: "porcentaje_carril",
      label: "% del carril (ancho)",
      value: round(Math.min(100, (lateralM / W) * 100), 1),
      unit: "%",
      marginPct: Math.ceil(quad(fitRel, quantRel)),
    });
  }
  return {
    label: "estimado",
    reference: `Escala: carril de ${String(W).replace(".", ",")} m entre las dos líneas detectadas en este fotograma.`,
    items,
  };
}

/** Largo estimado de una fisura (para metros de fisura por cada 100 m). */
export function crackLengthM(m: MeasuresResult | null | undefined): number | null {
  return m?.items.find((i) => i.key === "largo_m")?.value ?? null;
}
