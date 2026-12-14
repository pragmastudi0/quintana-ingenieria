import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ObservationEvidenceCard } from "@/components/ObservationEvidenceCard";
import type { ObservationMapRow } from "@/lib/export";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null }) }) },
  }),
}));
afterEach(() => cleanup());

const OBS = {
  id: "o1",
  class_code: "bache",
  class_label: "Bache",
  effective_class_code: "bache",
  effective_class_label: "Bache",
  validation_status: "no_revisado",
  confidence: 0.4,
  bbox: { x1: 1, y1: 1, x2: 5, y2: 5 },
  chainage_km: 4.1,
  chainage_is_estimated: true,
  position_confidence: "B",
  lat: null,
  lon: null,
  model_name: "rfdetr",
  model_version: "1",
  is_simulated: false,
  frame_storage_path: "p.jpg",
  frame_width: 1920,
  frame_height: 1080,
  technical_note: null,
  effective_severity: null,
  proposed_severity: null,
} as unknown as ObservationMapRow;

describe("trazabilidad del método de validación", () => {
  it("el historial muestra cómo se registró cada validación y el estado No revisado", () => {
    render(
      <ObservationEvidenceCard
        observation={OBS}
        indicatorClasses={[{ code: "bache", label_es: "Bache" }]}
        onValidate={vi.fn()}
        validations={[
          { id: "v3", observation_id: "o1", decision: "no_revisado", validated_class_code: null, validated_severity: null, technical_note: null, validated_by: "u", validated_at: "2026-12-10T12:03:00Z", method: "cierre" },
          { id: "v2", observation_id: "o1", decision: "confirmado", validated_class_code: null, validated_severity: null, technical_note: null, validated_by: "u", validated_at: "2026-12-10T12:02:00Z", method: "zona", zone_id: "z" },
          { id: "v1", observation_id: "o1", decision: "confirmado", validated_class_code: null, validated_severity: null, technical_note: null, validated_by: "u", validated_at: "2026-12-10T12:01:00Z", method: "grilla" },
        ]}
      />,
    );
    expect(screen.getAllByTestId("validation-method").map((e) => e.textContent)).toEqual([
      "Cierre de revisión",
      "Zona",
      "Grilla",
    ]);
    expect(screen.getAllByText("No revisado").length).toBeGreaterThanOrEqual(1);
  });
});
