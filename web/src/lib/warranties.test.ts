import { describe, expect, it } from "vitest";
import {
  classifyWarrantyStatus,
  filterMarkingWorks,
  type MarkingWorkStatusRow,
} from "./warranties";

const SAMPLE_ROWS: MarkingWorkStatusRow[] = [
  {
    id: "w1",
    org_id: "org1",
    route_id: "r1",
    route_code: "RP 34",
    route_name: "Altas Cumbres",
    direction: "ascendente",
    km_from: 10,
    km_to: 20,
    marking_type: "borde",
    material: "Termoplástico",
    executed_at: "2026-01-10",
    warranty_ends_at: "2027-06-10",
    responsible: "Ing. A",
    notes: null,
    days_remaining: 180,
    linked_surveys_count: 2,
    post_execution_surveys_count: 2,
    latest_survey_date: "2026-06-01",
  },
  {
    id: "w2",
    org_id: "org1",
    route_id: "r1",
    route_code: "RP 34",
    route_name: "Altas Cumbres",
    direction: "ascendente",
    km_from: 20,
    km_to: 30,
    marking_type: "eje",
    material: "Acrílico",
    executed_at: "2026-01-10",
    warranty_ends_at: "2027-01-20",
    responsible: "Ing. B",
    notes: null,
    days_remaining: 45,
    linked_surveys_count: 0,
    post_execution_surveys_count: 0,
    latest_survey_date: null,
  },
  {
    id: "w3",
    org_id: "org1",
    route_id: "r1",
    route_code: "RP 34",
    route_name: "Altas Cumbres",
    direction: "descendente",
    km_from: 5,
    km_to: 10,
    marking_type: "otras",
    material: "Pintura en frío",
    executed_at: "2024-01-10",
    warranty_ends_at: "2025-01-10",
    responsible: "Ing. C",
    notes: null,
    days_remaining: -10,
    linked_surveys_count: 1,
    post_execution_surveys_count: 1,
    latest_survey_date: "2024-10-01",
  },
];

describe("warranties helpers", () => {
  it("clasifica garantías vigentes, por vencer y vencidas según umbral configurable", () => {
    expect(classifyWarrantyStatus(180, 90)).toBe("vigente");
    expect(classifyWarrantyStatus(45, 90)).toBe("por_vencer");
    expect(classifyWarrantyStatus(45, 30)).toBe("vigente");
    expect(classifyWarrantyStatus(-1, 90)).toBe("vencida");
  });

  it("filtra vigentes, por vencer, vencidas y sin relevamiento posterior", () => {
    expect(filterMarkingWorks(SAMPLE_ROWS, "vigentes", 90).map((r) => r.id)).toEqual([
      "w1",
      "w2",
    ]);
    expect(
      filterMarkingWorks(SAMPLE_ROWS, "por_vencer", 90).map((r) => r.id),
    ).toEqual(["w2"]);
    expect(
      filterMarkingWorks(SAMPLE_ROWS, "sin_relevamiento_posterior", 90).map(
        (r) => r.id,
      ),
    ).toEqual(["w2"]);
    expect(filterMarkingWorks(SAMPLE_ROWS, "vencidas", 90).map((r) => r.id)).toEqual([
      "w3",
    ]);
  });
});
