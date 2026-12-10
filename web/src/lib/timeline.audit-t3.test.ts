// Auditoría 2026-12-10 — Tanda 3, M-12: la pintura trae además borde izquierdo y derecho por
// separado. El promedio de la celda no puede contar el borde tres veces.
import { describe, expect, it } from "vitest";
import { buildTimelineMatrix, cellKey, type RouteTimelinePayload } from "./timeline";

const base = {
  survey_id: "s1",
  run_id: "run1",
  segment_km_start: 10.0,
  segment_km_end: 10.1,
  segment_length_m: 100,
  frames_count: 3,
  is_simulated: false,
  model_name: "classic-hsv-lab",
  model_version: "1.0.0",
};

const PAYLOAD: RouteTimelinePayload = {
  route: { id: "r1", code: "RP-34", name: "Altas Cumbres" },
  direction: "ascendente",
  segment_length_m: 100,
  surveys: [
    {
      id: "s1",
      survey_date: "2026-01-15",
      camera_model: "iPhone",
      km_from: 10,
      km_to: 10.1,
      direction: "ascendente",
      latest_run_id: "run1",
      is_simulated: false,
      run_status: "revision_pendiente",
      model_name: "rfdetr-small-rdd2022",
      model_version: "0.1.0-rdd2022",
    },
  ],
  pavement_segments: [],
  paint_segments: [
    { ...base, marking_type: "borde", avg_visible_continuity_pct: 60 },
    { ...base, marking_type: "borde_izquierdo", avg_visible_continuity_pct: 80 },
    { ...base, marking_type: "borde_derecho", avg_visible_continuity_pct: 40 },
    { ...base, marking_type: "eje", avg_visible_continuity_pct: 50 },
  ],
};

describe("M-12 — pintura por lado en la línea de tiempo", () => {
  it("promedia borde, eje y otras sin repetir el borde por lado", () => {
    const cell = buildTimelineMatrix(PAYLOAD).cells[cellKey("s1", 10.0)];
    expect(cell.paintContinuityAvg).toBe(55);
  });

  it("conserva cada lado por separado", () => {
    const cell = buildTimelineMatrix(PAYLOAD).cells[cellKey("s1", 10.0)];
    expect(cell.paintByType.borde_izquierdo).toBe(80);
    expect(cell.paintByType.borde_derecho).toBe(40);
  });
});
