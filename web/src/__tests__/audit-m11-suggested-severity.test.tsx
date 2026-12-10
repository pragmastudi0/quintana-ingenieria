// M-11 (decisión del usuario, 2026-12-10): se mantiene la severidad propuesta por el modelo, pero
// rotulada «Sugerida por el modelo según su confianza – no es una medición» en interfaz y
// exportación, y fuera del PDF del informe (queda solo como ayuda para validar).
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SUGGESTED_SEVERITY_LABEL } from "@/lib/domain";
import {
  observationsToCsv,
  observationsToGeoJson,
  type ObservationMapRow,
} from "@/lib/export";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) },
  }),
}));

afterEach(cleanup);

const BASE: ObservationMapRow = {
  id: "obs-1", org_id: "org-1", survey_id: "srv-1", video_id: "vid-1", run_id: "run-1",
  frame_id: "frm-1", detection_index: 0, indicator_group: "baches", class_code: "bache",
  class_label: "Bache", proposed_severity: "alta", confidence: 0.81,
  bbox: { x: 1, y: 2, w: 3, h: 4 }, metrics: null, chainage_km: 10.5,
  chainage_is_estimated: true, position_confidence: "B", observed_at: null,
  model_name: "rfdetr-small-rdd2022", model_version: "0.1.0-rdd2022",
  created_at: "2026-12-09T13:00:00Z", is_simulated: false, license_status: "verified",
  validation_status: "detectado_por_ia", effective_class_code: "bache",
  effective_class_label: "Bache", effective_severity: "alta", technical_note: null,
  validated_by: null, validated_at: null, frame_storage_path: "o/s/f.jpg",
  frame_width: 640, frame_height: 480, timestamp_ms: 1000, survey_timestamp_ms: 1000,
  lat: -31.42, lon: -64.18,
};
const VALIDATED: ObservationMapRow = {
  ...BASE, id: "obs-2", validation_status: "corregido", effective_severity: "baja",
  validated_by: "u1", validated_at: "2026-12-10T10:00:00Z",
};

function csvRecords(csv: string) {
  const [head, ...rows] = csv.split("\n");
  const cols = head.split(",");
  return rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [cols[i], v])));
}

describe("M-11 — severidad sugerida rotulada", () => {
  it("el rótulo es el pedido por el usuario", () => {
    expect(SUGGESTED_SEVERITY_LABEL).toBe(
      "Sugerida por el modelo según su confianza – no es una medición",
    );
  });

  it("CSV: separa la sugerida (con su aviso) de la validada y no mezcla ambas", () => {
    const csv = observationsToCsv([BASE, VALIDATED]);
    const head = csv.split("\n")[0];
    expect(head).not.toContain("severidad_efectiva");
    const [raw, validated] = csvRecords(csv);
    expect(raw.severidad_sugerida_modelo).toBe("alta");
    expect(raw.aviso_severidad_sugerida).toBe(SUGGESTED_SEVERITY_LABEL);
    expect(raw.severidad_validada).toBe("");
    expect(validated.severidad_sugerida_modelo).toBe("alta");
    expect(validated.severidad_validada).toBe("baja");
  });

  it("CSV: sin sugerencia del modelo no aparece el aviso", () => {
    const [row] = csvRecords(observationsToCsv([{ ...BASE, proposed_severity: null }]));
    expect(row.severidad_sugerida_modelo).toBe("");
    expect(row.aviso_severidad_sugerida).toBe("");
  });

  it("GeoJSON: propiedades separadas y rotuladas, sin effective_severity", () => {
    const fc = observationsToGeoJson([BASE, VALIDATED]);
    const [a, b] = fc.features.map((f) => (f as { properties: Record<string, unknown> }).properties);
    expect(a).not.toHaveProperty("effective_severity");
    expect(a).toMatchObject({
      suggested_severity: "alta",
      suggested_severity_note: SUGGESTED_SEVERITY_LABEL,
      validated_severity: null,
    });
    expect(b).toMatchObject({ suggested_severity: "alta", validated_severity: "baja" });
  });

  it("interfaz de validación: muestra la sugerencia con su rótulo", async () => {
    const { ObservationEvidenceCard } = await import("@/components/ObservationEvidenceCard");
    render(
      <ObservationEvidenceCard
        observation={BASE}
        validations={[]}
        indicatorClasses={[]}
        onValidate={vi.fn()}
      />,
    );
    const hint = screen.getByTestId("suggested-severity");
    expect(hint.textContent).toContain(SUGGESTED_SEVERITY_LABEL);
    expect(hint.textContent?.toLowerCase()).toContain("alta");
  });
});
