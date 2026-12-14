// Índice de condición por tramo de 100 m (0–100 por deducción), solo con observaciones validadas.
import { describe, expect, it } from "vitest";
import { computeConditionIndex, INDEX_CONFIG, type IndexObservation } from "@/lib/condition-index";

const OBS: IndexObservation[] = [
  // Tramo 1,000–1,100
  { id: "a", chainage_km: 1.02, chainage_start_km: 1.02, chainage_end_km: 1.024, effective_class_code: "bache", effective_severity: "media", validation_status: "confirmado" },
  { id: "b", chainage_km: 1.05, chainage_start_km: 1.05, chainage_end_km: 1.05, effective_class_code: "fisura_longitudinal", effective_severity: null, validation_status: "confirmado" },
  { id: "c", chainage_km: 1.08, chainage_start_km: 1.08, chainage_end_km: 1.082, effective_class_code: "fisura_transversal", effective_severity: "alta", validation_status: "corregido" },
  // No cuentan: rechazada, sin revisar, pendiente
  { id: "x", chainage_km: 1.03, chainage_start_km: 1.03, chainage_end_km: 1.09, effective_class_code: "bache", effective_severity: "alta", validation_status: "rechazado" },
  { id: "y", chainage_km: 1.04, chainage_start_km: 1.04, chainage_end_km: 1.04, effective_class_code: "bache", effective_severity: null, validation_status: "no_revisado" },
  { id: "z", chainage_km: 1.06, chainage_start_km: 1.06, chainage_end_km: 1.06, effective_class_code: "bache", effective_severity: null, validation_status: "detectado_por_ia" },
  // Tramo 1,100–1,200
  { id: "d", chainage_km: 1.15, chainage_start_km: null, chainage_end_km: null, effective_class_code: "bache", effective_severity: "baja", validation_status: "confirmado" },
];

describe("índice de condición por tramo", () => {
  it("pesos documentados en el archivo de configuración", () => {
    expect(INDEX_CONFIG.peso_clase.bache).toBe(10);
    expect(INDEX_CONFIG.peso_clase.fisura_longitudinal).toBe(3);
    expect(INDEX_CONFIG.peso_clase.fisura_transversal).toBe(4);
    expect(INDEX_CONFIG.peso_severidad).toEqual({ baja: 1, media: 2, alta: 3, sin_asignar: 1 });
  });

  it("caso calculado a mano", () => {
    // Tramo 1,000–1,100:
    //   a) bache, media, 4 m:   10 × 2 × (1 + 4/10)   = 28
    //   b) fisura long., s/sev, 1 m (mínimo): 3 × 1 × (1 + 1/10) = 3,3
    //   c) fisura transv., alta, 2 m: 4 × 3 × (1 + 2/10) = 14,4
    //   deducción 45,7 → índice 54,3 → Regular; parcial (b no tiene severidad)
    // Tramo 1,100–1,200:
    //   d) bache, baja, sin extensión → 1 m: 10 × 1 × 1,1 = 11 → índice 89 → Bueno
    const segs = computeConditionIndex(OBS, 100);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({ segmentKmStart: 1.0, segmentKmEnd: 1.1, count: 3, deduction: 45.7, index: 54.3, category: "regular", partial: true });
    expect(segs[1]).toMatchObject({ segmentKmStart: 1.1, count: 1, deduction: 11, index: 89, category: "bueno", partial: false });
  });

  it("el factor de extensión tiene tope 3 y el índice no baja de 0", () => {
    const many: IndexObservation[] = Array.from({ length: 5 }, (_, i) => ({
      id: `p${i}`, chainage_km: 2.01 + i * 0.01, chainage_start_km: 2.0, chainage_end_km: 2.05,
      effective_class_code: "piel_de_cocodrilo", effective_severity: "alta", validation_status: "confirmado",
    }));
    const [seg] = computeConditionIndex(many, 100);
    // 8 × 3 × min(3, 1 + 50/10) = 72 cada una → 360 → índice 0, Malo
    expect(seg.deduction).toBe(360);
    expect(seg.index).toBe(0);
    expect(seg.category).toBe("malo");
  });

  it("suma metros de fisura por cada 100 m con las medidas estimadas disponibles", () => {
    const segs = computeConditionIndex(OBS, 100, { b: { largo_m: 1.5 }, c: { largo_m: 0.8 } });
    expect(segs[0].crackMetersPer100m).toBeCloseTo(2.3, 5);
    expect(segs[1].crackMetersPer100m).toBeNull();
  });
});
