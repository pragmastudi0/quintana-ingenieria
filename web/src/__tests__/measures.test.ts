// Medidas estimadas de apoyo: escala por fotograma con el ancho de carril entre las dos líneas
// detectadas. Sin referencia confiable no hay medida. Nunca profundidad ni ancho de fisura.
import { describe, expect, it } from "vitest";
import { estimateMeasures, fitLaneGeometry, type MeasuresConfig } from "@/lib/measures";

const W = 160;
const H = 90;
const CFG: MeasuresConfig = {
  laneWidthM: 3.5,
  laneWidthUncertaintyM: 0.25,
  horizontalFovDeg: 70,
  fovUncertaintyPct: 10,
  minRowsWithBothLines: 6,
  maxFitRmsPx: 1.5,
};

/** Carril sintético: punto de fuga en y=30; ancho = 2·(y−30) px de máscara. */
function laneMask({ withEdge = true, rows = [50, 86] as [number, number] } = {}) {
  const m = new Uint8Array(W * H);
  for (let y = rows[0]; y <= rows[1]; y += 1) {
    const xl = Math.round(80 - (y - 30) * 0.9);
    const xr = Math.round(80 + (y - 30) * 1.1);
    for (const dx of [-1, 0, 1]) {
      if (xl + dx >= 0 && xl + dx < W) m[y * W + xl + dx] = 2; // eje
      if (withEdge && xr + dx >= 0 && xr + dx < W) m[y * W + xr + dx] = 1; // borde
    }
  }
  return m;
}

const FRAME = { width: 1920, height: 1080 };

describe("geometría del carril", () => {
  it("ajusta las dos líneas y el punto de fuga", () => {
    const g = fitLaneGeometry(laneMask(), W, H, CFG);
    expect(g).not.toBeNull();
    expect(g!.vanishingRow).toBeCloseTo(30, 0);
    expect(g!.laneWidthAt(80)).toBeCloseTo(100, 0);
  });

  it("sin la segunda línea no hay referencia", () => {
    expect(fitLaneGeometry(laneMask({ withEdge: false }), W, H, CFG)).toBeNull();
  });

  it("con pocas filas con ambas líneas no hay referencia", () => {
    expect(fitLaneGeometry(laneMask({ rows: [80, 83] }), W, H, CFG)).toBeNull();
  });
});

describe("medidas por clase", () => {
  it("bache: diámetro aproximado con margen", () => {
    // Fila central 900 px (máscara 75): ancho 90 → 1080 px = 3,5 m → 308,6 px/m. Caja de 300 px.
    const m = estimateMeasures({ classCode: "bache", bbox: { x1: 800, y1: 850, x2: 1100, y2: 950 }, frame: FRAME, mask: laneMask(), maskWidth: W, maskHeight: H, config: CFG });
    expect(m).not.toBeNull();
    expect(m!.items).toEqual([expect.objectContaining({ key: "diametro_m", value: 0.97, unit: "m" })]);
    expect(m!.items[0].marginPct).toBeGreaterThanOrEqual(7);
    expect(m!.label).toBe("estimado");
  });

  it("fisura transversal: largo por el ancho de la caja", () => {
    const m = estimateMeasures({ classCode: "fisura_transversal", bbox: { x1: 800, y1: 850, x2: 1100, y2: 950 }, frame: FRAME, mask: laneMask(), maskWidth: W, maskHeight: H, config: CFG });
    expect(m!.items).toEqual([expect.objectContaining({ key: "largo_m", value: 0.97 })]);
  });

  it("fisura longitudinal: largo a lo largo de la calzada (plano de la calzada)", () => {
    // f = 960/tan(35°) = 1371,0 px. Z(780) = f·3,5/840 = 5,712 m; Z(960) = f·3,5/1200 = 3,999 m.
    const m = estimateMeasures({ classCode: "fisura_longitudinal", bbox: { x1: 900, y1: 780, x2: 960, y2: 960 }, frame: FRAME, mask: laneMask(), maskWidth: W, maskHeight: H, config: CFG });
    expect(m!.items[0]).toMatchObject({ key: "largo_m", value: 1.71 });
    expect(m!.items[0].marginPct).toBeGreaterThan(10);
  });

  it("piel de cocodrilo: área y % del carril", () => {
    // Ancho 600 px en la fila 870 (máscara 72,5: 85 → 1020 px → 291,4 px/m) = 2,06 m; largo 1,71 m.
    const m = estimateMeasures({ classCode: "piel_de_cocodrilo", bbox: { x1: 700, y1: 780, x2: 1300, y2: 960 }, frame: FRAME, mask: laneMask(), maskWidth: W, maskHeight: H, config: CFG });
    const byKey = Object.fromEntries(m!.items.map((i) => [i.key, i.value]));
    expect(byKey.area_m2).toBeCloseTo(3.5, 1);
    expect(byKey.porcentaje_carril).toBeCloseTo(58.8, 0);
  });

  it("sin referencia confiable no se muestra ninguna medida", () => {
    const m = estimateMeasures({ classCode: "bache", bbox: { x1: 800, y1: 850, x2: 1100, y2: 950 }, frame: FRAME, mask: laneMask({ withEdge: false }), maskWidth: W, maskHeight: H, config: CFG });
    expect(m).toBeNull();
  });

  it("caja por encima del punto de fuga: sin medida", () => {
    const m = estimateMeasures({ classCode: "bache", bbox: { x1: 800, y1: 100, x2: 1100, y2: 300 }, frame: FRAME, mask: laneMask(), maskWidth: W, maskHeight: H, config: CFG });
    expect(m).toBeNull();
  });

  it("nunca estima profundidad ni ancho de fisura", () => {
    const keys = ["bache", "fisura_longitudinal", "fisura_transversal", "piel_de_cocodrilo"].flatMap(
      (classCode) =>
        estimateMeasures({ classCode, bbox: { x1: 700, y1: 780, x2: 1300, y2: 960 }, frame: FRAME, mask: laneMask(), maskWidth: W, maskHeight: H, config: CFG })?.items.map((i) => i.key) ?? [],
    );
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(k).not.toMatch(/profund|ancho_fisura|abertura/);
  });
});
