// Severidad visual: medidas en la ficha (ocultas sin referencia), lectura de máscaras guardadas
// y el índice por tramo en la línea de tiempo junto a la continuidad de pintura.
import { deflateSync } from "node:zlib";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ObservationEvidenceCard } from "@/components/ObservationEvidenceCard";
import { RouteTimelineWorkspace } from "@/components/RouteTimelineWorkspace";
import type { ObservationMapRow } from "@/lib/export";
import { measuresFromMaskRows } from "@/lib/measures-server";
import { buildTimelineMatrix, cellKey, type RouteTimelinePayload } from "@/lib/timeline";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    rpc: async () => ({ data: [], error: null }),
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) },
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
afterEach(() => cleanup());

const OBS = {
  id: "o1",
  run_id: "run-1",
  frame_id: "fr-1",
  class_code: "bache",
  class_label: "Bache",
  effective_class_code: "bache",
  effective_class_label: "Bache",
  validation_status: "detectado_por_ia",
  confidence: 0.8,
  bbox: { x1: 800, y1: 850, x2: 1100, y2: 950 },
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

function laneMaskHex(withEdge: boolean) {
  const W = 160;
  const H = 90;
  const m = new Uint8Array(W * H);
  for (let y = 50; y <= 86; y += 1) {
    const xl = Math.round(80 - (y - 30) * 0.9);
    const xr = Math.round(80 + (y - 30) * 1.1);
    for (const dx of [-1, 0, 1]) {
      m[y * W + xl + dx] = 2;
      if (withEdge) m[y * W + xr + dx] = 1;
    }
  }
  return "\\x" + deflateSync(Buffer.from(m)).toString("hex");
}

describe("medidas desde las máscaras guardadas", () => {
  it("lee la máscara (bytea) y estima por observación; sin referencia no hay entrada", () => {
    const out = measuresFromMaskRows(
      [OBS, { ...OBS, id: "o2", frame_id: "fr-2" }, { ...OBS, id: "o3", frame_id: "fr-sin-mascara" }],
      [
        { run_id: "run-1", frame_id: "fr-1", mask_zlib: laneMaskHex(true), mask_width: 160, mask_height: 90 },
        { run_id: "run-1", frame_id: "fr-2", mask_zlib: laneMaskHex(false), mask_width: 160, mask_height: 90 },
      ],
    );
    expect(Object.keys(out)).toEqual(["o1"]);
    expect(out.o1.items[0]).toMatchObject({ key: "diametro_m", value: 0.97 });
  });
});

describe("ficha: medidas estimadas", () => {
  it("muestra las medidas rotuladas «estimado» con su margen", () => {
    render(
      <ObservationEvidenceCard
        observation={OBS}
        validations={[]}
        indicatorClasses={[]}
        onValidate={vi.fn()}
        measures={{ label: "estimado", reference: "Escala: carril de 3,5 m entre las dos líneas detectadas en este fotograma.", items: [{ key: "diametro_m", label: "Diámetro aproximado", value: 0.97, unit: "m", marginPct: 8 }] }}
      />,
    );
    const box = screen.getByTestId("measures-box");
    expect(box.textContent).toContain("Diámetro aproximado: 0,97 m");
    expect(box.textContent).toContain("estimado ± 8 %");
    expect(box.textContent).toContain("No se estima profundidad ni ancho de fisura");
  });

  it("sin referencia confiable no se muestra nada", () => {
    render(<ObservationEvidenceCard observation={OBS} validations={[]} indicatorClasses={[]} onValidate={vi.fn()} measures={null} />);
    expect(screen.queryByTestId("measures-box")).toBeNull();
  });
});

const PAYLOAD: RouteTimelinePayload = {
  route: { id: "r1", code: "E96", name: "Ruta" },
  direction: "ascendente",
  segment_length_m: 100,
  surveys: [
    { id: "s1", survey_date: "2026-12-10", camera_model: "iPhone", km_from: 1, km_to: 1.2, direction: "ascendente", latest_run_id: "run1", is_simulated: false, run_status: "finalizado", model_name: "rfdetr", model_version: "1" },
  ],
  pavement_segments: [
    { survey_id: "s1", segment_km_start: 1.0, segment_km_end: 1.1, total_observations: 3, active_observations: 3, validated_observations: 3, has_simulated: false, by_class: { bache: 1 }, by_validation: { confirmado: 3 } },
  ],
  paint_segments: [
    { survey_id: "s1", run_id: "run1", segment_km_start: 1.0, segment_km_end: 1.1, segment_length_m: 100, marking_type: "borde", avg_visible_continuity_pct: 80, frames_count: 10, is_simulated: false, model_name: "classic", model_version: "1" },
  ],
  validated_observations: [
    { survey_id: "s1", id: "a", chainage_km: 1.02, chainage_start_km: 1.02, chainage_end_km: 1.024, effective_class_code: "bache", effective_severity: "media", validation_status: "confirmado" },
    { survey_id: "s1", id: "b", chainage_km: 1.05, chainage_start_km: 1.05, chainage_end_km: 1.05, effective_class_code: "fisura_longitudinal", effective_severity: null, validation_status: "confirmado" },
    { survey_id: "s1", id: "c", chainage_km: 1.08, chainage_start_km: 1.08, chainage_end_km: 1.082, effective_class_code: "fisura_transversal", effective_severity: "alta", validation_status: "corregido" },
  ],
} as unknown as RouteTimelinePayload;

describe("índice por tramo en la línea de tiempo", () => {
  it("cada celda lleva el índice calculado con las validadas de ese relevamiento", () => {
    const matrix = buildTimelineMatrix(PAYLOAD, { b: { largo_m: 1.5 } });
    const cell = matrix.cells[cellKey("s1", 1.0)];
    expect(cell.conditionIndex).toMatchObject({ index: 54.3, category: "regular", partial: true, crackMetersPer100m: 1.5 });
  });

  it("se muestra junto a la continuidad de pintura y el detalle explica cómo se calcula", () => {
    render(<RouteTimelineWorkspace routeId="r1" payload={PAYLOAD} measuresById={{ b: { largo_m: 1.5 } }} />);
    const cellButton = screen.getByRole("button", { name: /Índice 54/ });
    expect(cellButton.textContent).toContain("80%");
    fireEvent.click(cellButton);
    expect(screen.getByText(/Índice de condición: 54,3 · Regular \(parcial\)/)).toBeInTheDocument();
    expect(screen.getByText(/1,5 m de fisura cada 100 m \(estimado\)/)).toBeInTheDocument();
    expect(screen.getByText(/solo observaciones validadas/i)).toBeInTheDocument();
  });
});
