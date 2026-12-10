import { describe, expect, it } from "vitest";
import {
  DEFAULT_TIERS,
  explainTiers,
  isPending,
  kmBuckets,
  proposeZones,
  representativeIds,
  tierOf,
  trayCounts,
  type ReviewObservation,
} from "@/lib/review";
import { VALIDATION_STATUS_LABELS, VALIDATION_METHOD_LABELS } from "@/lib/export";

function obs(id: string, over: Partial<ReviewObservation> = {}): ReviewObservation {
  return {
    id,
    confidence: 0.6,
    chainage_km: 1,
    effective_class_code: "bache",
    effective_class_label: "Bache",
    validation_status: "detectado_por_ia",
    lat: -31,
    lon: -64,
    ...over,
  };
}

describe("bandejas por confianza", () => {
  const tiers = { ...DEFAULT_TIERS, high: 0.64, low: 0.278 };

  it("asigna Alta desde el umbral alto, Baja por debajo del bajo y Media en el medio", () => {
    expect(tierOf(0.64, tiers)).toBe("alta");
    expect(tierOf(0.6399, tiers)).toBe("media");
    expect(tierOf(0.278, tiers)).toBe("media");
    expect(tierOf(0.2779, tiers)).toBe("baja");
  });

  it("cuenta solo las pendientes en cada bandeja", () => {
    const rows = [
      obs("a", { confidence: 0.9 }),
      obs("b", { confidence: 0.7, validation_status: "confirmado" }),
      obs("c", { confidence: 0.5 }),
      obs("d", { confidence: 0.26 }),
      obs("e", { confidence: 0.27, validation_status: "no_revisado" }),
    ];
    expect(trayCounts(rows, tiers)).toEqual({ alta: 1, media: 1, baja: 1 });
    expect(isPending(rows[4])).toBe(false);
  });

  it("por defecto usa 0,5 y 0,35", () => {
    expect(DEFAULT_TIERS.high).toBe(0.5);
    expect(DEFAULT_TIERS.low).toBe(0.35);
  });

  it("explica cómo se calcularon (o que son valores por defecto)", () => {
    const def = explainTiers({ ...DEFAULT_TIERS, validations_count: 25 }).join(" ");
    expect(def).toMatch(/25 validaciones/);
    expect(def).toMatch(/mínimo 30/);
    expect(def).toMatch(/0,50/);
    const calc = explainTiers({
      ...DEFAULT_TIERS,
      high: 0.64,
      high_source: "calculado",
      high_n: 36,
      high_rate: 0.9167,
      low: 0.278,
      low_source: "calculado",
      low_n: 74,
      low_rate: 0.5,
      validations_count: 80,
    }).join(" ");
    expect(calc).toMatch(/0,64/);
    expect(calc).toMatch(/92 %/);
    expect(calc).toMatch(/36 validaciones/);
    expect(calc).toMatch(/0,28/);
  });
});

describe("zonas", () => {
  it("agrupa detecciones consecutivas de la misma clase a menos de 15 m", () => {
    const rows = [
      obs("b1", { chainage_km: 1.0, confidence: 0.5 }),
      obs("b2", { chainage_km: 1.01, confidence: 0.9 }),
      obs("b3", { chainage_km: 1.022, confidence: 0.4 }),
      obs("b4", { chainage_km: 1.05 }), // 28 m después: fuera
      obs("f1", { chainage_km: 1.011, effective_class_code: "fisura_longitudinal" }),
      obs("b5", { chainage_km: 1.06 }),
      obs("done", { chainage_km: 1.005, validation_status: "confirmado" }),
      obs("nokm", { chainage_km: null }),
    ];
    const zones = proposeZones(rows, 15);
    expect(zones.map((z) => z.observationIds)).toEqual([
      ["b1", "b2", "b3"],
      ["b4", "b5"],
    ]);
    expect(zones[0]).toMatchObject({ classCode: "bache", kmStart: 1.0, kmEnd: 1.022 });
  });

  it("la distancia máxima es configurable", () => {
    const rows = [obs("a", { chainage_km: 1.0 }), obs("b", { chainage_km: 1.012 })];
    expect(proposeZones(rows, 10)).toHaveLength(0);
    expect(proposeZones(rows, 15)).toHaveLength(1);
  });

  it("elige 4 fotos representativas: inicio, medio, fin y la de mayor confianza", () => {
    const rows = [
      obs("z1", { chainage_km: 1.0 }),
      obs("z2", { chainage_km: 1.005, confidence: 0.95 }),
      obs("z3", { chainage_km: 1.01 }),
      obs("z4", { chainage_km: 1.015 }),
      obs("z5", { chainage_km: 1.02 }),
    ];
    expect(representativeIds(rows)).toEqual(["z1", "z3", "z5", "z2"]);
    // Con 2 detecciones no se repiten fotos
    expect(representativeIds(rows.slice(0, 2))).toEqual(["z1", "z2"]);
  });
});

describe("revisión por kilómetro", () => {
  it("cuenta pendientes por km", () => {
    const rows = [
      obs("a", { chainage_km: 3.9 }),
      obs("b", { chainage_km: 4.1 }),
      obs("c", { chainage_km: 4.9, validation_status: "rechazado" }),
      obs("d", { chainage_km: null }),
    ];
    expect(kmBuckets(rows).map(({ km, pending, total }) => ({ km, pending, total }))).toEqual([
      { km: 3, pending: 1, total: 1 },
      { km: 4, pending: 1, total: 2 },
    ]);
  });
});

describe("rótulos", () => {
  it("«No revisado» es un estado propio y los métodos tienen nombre", () => {
    expect(VALIDATION_STATUS_LABELS.no_revisado).toBe("No revisado");
    expect(VALIDATION_METHOD_LABELS).toMatchObject({
      individual: "Individual",
      grilla: "Grilla",
      zona: "Zona",
      cierre: "Cierre de revisión",
    });
  });
});

describe("km en el mapa", () => {
  it("un punto por km con color según pendientes y rótulo", async () => {
    const { kmMarkerFeatures } = await import("@/lib/review");
    const fc = kmMarkerFeatures(
      [
        { km: 3, pending: 0, total: 2, lat: -31, lon: -64 },
        { km: 4, pending: 6, total: 8, lat: -31.01, lon: -64 },
        { km: 5, pending: 2, total: 2, lat: null, lon: null },
      ],
      4,
    );
    expect(fc.features).toHaveLength(2);
    expect(fc.features[0].properties).toMatchObject({ km: 3, color: "#16a34a", label: "km 3 · 0", isSelected: 0 });
    expect(fc.features[1].properties).toMatchObject({ km: 4, color: "#dc2626", isSelected: 1 });
    expect(fc.features[1].geometry.coordinates).toEqual([-64, -31.01]);
  });
});
