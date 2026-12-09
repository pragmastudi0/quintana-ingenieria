import { describe, expect, it } from "vitest";
import {
  observationsToCsv,
  observationsToGeoJson,
  type ObservationMapRow,
} from "@/lib/export";

const SAMPLE_OBS: ObservationMapRow = {
  id: "obs-1",
  org_id: "org-1",
  survey_id: "srv-1",
  video_id: "vid-1",
  run_id: "run-1",
  frame_id: "frm-1",
  detection_index: 0,
  indicator_group: "fisuras",
  class_code: "fisura_longitudinal",
  class_label: "Fisura longitudinal",
  proposed_severity: "media",
  confidence: 0.875,
  bbox: { x: 10, y: 20, w: 120, h: 80 },
  metrics: { rdd_code: "D00" },
  chainage_km: 12.345,
  chainage_is_estimated: true,
  position_confidence: "B",
  observed_at: "2026-12-09T13:00:05Z",
  model_name: "mock",
  model_version: "0.1.0",
  created_at: "2026-12-09T13:01:00Z",
  is_simulated: true,
  license_status: "simulated",
  validation_status: "confirmado",
  effective_class_code: "fisura_longitudinal",
  effective_class_label: "Fisura longitudinal",
  effective_severity: "alta",
  technical_note: 'Nota con "comillas", coma',
  validated_by: "user-1",
  validated_at: "2026-12-09T14:00:00Z",
  frame_storage_path: "org-1/srv-1/run-1/frame_0000005000.jpg",
  frame_width: 1920,
  frame_height: 1080,
  timestamp_ms: 5000,
  survey_timestamp_ms: 5000,
  lat: -31.4201,
  lon: -64.1885,
};

describe("export helpers", () => {
  it("serializes observations to CSV with metadata, simulated flag and CSV escaping", () => {
    const csv = observationsToCsv([SAMPLE_OBS]);
    const lines = csv.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("progresiva_es_estimada");
    expect(lines[0]).toContain("es_simulado");
    expect(lines[1]).toContain("12.345");
    expect(lines[1]).toContain("confirmado");
    expect(lines[1]).toContain("true");
    expect(lines[1]).toContain('"Nota con ""comillas"", coma"');
  });

  it("serializes survey track LineString and observations to GeoJSON FeatureCollection", () => {
    const fc = observationsToGeoJson([SAMPLE_OBS], {
      type: "LineString",
      coordinates: [
        [-64.188, -31.42],
        [-64.189, -31.419],
      ],
    });
    expect(fc.type).toBe("FeatureCollection");
    expect(fc.features).toHaveLength(2);
    expect(fc.features[0]).toMatchObject({
      type: "Feature",
      properties: { feature_type: "survey_track" },
    });
    expect(fc.features[1]).toMatchObject({
      type: "Feature",
      id: "obs-1",
      geometry: { type: "Point", coordinates: [-64.1885, -31.4201] },
      properties: {
        is_simulated: true,
        chainage_is_estimated: true,
        validation_status: "confirmado",
      },
    });
  });
});
