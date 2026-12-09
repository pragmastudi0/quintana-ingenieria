import { describe, expect, it } from "vitest";
import {
  buildTimelineMatrix,
  cellKey,
  compareTwoDates,
  evaluateFrameDistanceWarning,
  type NearestFrameCandidate,
  type RouteTimelinePayload,
} from "./timeline";

const THREE_DATE_PAYLOAD: RouteTimelinePayload = {
  route: { id: "r1", code: "RP-34", name: "Altas Cumbres" },
  direction: "ascendente",
  segment_length_m: 100,
  surveys: [
    {
      id: "s1",
      survey_date: "2026-01-15",
      camera_model: "iPhone",
      km_from: 10,
      km_to: 10.3,
      direction: "ascendente",
      latest_run_id: "run1",
      is_simulated: true,
      run_status: "revision_pendiente",
      model_name: "mock",
      model_version: "0.1.0",
    },
    {
      id: "s2",
      survey_date: "2026-03-15",
      camera_model: "iPhone",
      km_from: 10,
      km_to: 10.3,
      direction: "ascendente",
      latest_run_id: "run2",
      is_simulated: true,
      run_status: "revision_pendiente",
      model_name: "mock",
      model_version: "0.1.0",
    },
    {
      id: "s3",
      survey_date: "2026-05-15",
      camera_model: "iPhone",
      km_from: 10,
      km_to: 10.3,
      direction: "ascendente",
      latest_run_id: "run3",
      is_simulated: true,
      run_status: "revision_pendiente",
      model_name: "mock",
      model_version: "0.1.0",
    },
  ],
  pavement_segments: [
    {
      survey_id: "s1",
      segment_km_start: 10.1,
      segment_km_end: 10.2,
      total_observations: 1,
      active_observations: 1,
      validated_observations: 1,
      has_simulated: true,
      by_class: { fisura_longitudinal: 1, parche: 1 },
      by_validation: { confirmado: 1 },
    },
    {
      survey_id: "s2",
      segment_km_start: 10.1,
      segment_km_end: 10.2,
      total_observations: 2,
      active_observations: 2,
      validated_observations: 2,
      has_simulated: true,
      by_class: { fisura_longitudinal: 1, piel_de_cocodrilo: 1 },
      by_validation: { confirmado: 2 },
    },
    {
      survey_id: "s3",
      segment_km_start: 10.1,
      segment_km_end: 10.2,
      total_observations: 3,
      active_observations: 3,
      validated_observations: 3,
      has_simulated: true,
      by_class: { fisura_longitudinal: 1, piel_de_cocodrilo: 1, bache: 1 },
      by_validation: { confirmado: 3 },
    },
  ],
  paint_segments: [
    {
      survey_id: "s1",
      run_id: "run1",
      segment_km_start: 10.1,
      segment_km_end: 10.2,
      segment_length_m: 100,
      marking_type: "borde",
      avg_visible_continuity_pct: 92,
      frames_count: 10,
      is_simulated: true,
      model_name: "mock",
      model_version: "0.1.0",
    },
    {
      survey_id: "s2",
      run_id: "run2",
      segment_km_start: 10.1,
      segment_km_end: 10.2,
      segment_length_m: 100,
      marking_type: "borde",
      avg_visible_continuity_pct: 70,
      frames_count: 10,
      is_simulated: true,
      model_name: "mock",
      model_version: "0.1.0",
    },
    {
      survey_id: "s3",
      run_id: "run3",
      segment_km_start: 10.1,
      segment_km_end: 10.2,
      segment_length_m: 100,
      marking_type: "borde",
      avg_visible_continuity_pct: 42,
      frames_count: 10,
      is_simulated: true,
      model_name: "mock",
      model_version: "0.1.0",
    },
    // Tramo 10.0 sin deterioro ni caída de pintura
    {
      survey_id: "s1",
      run_id: "run1",
      segment_km_start: 10.0,
      segment_km_end: 10.1,
      segment_length_m: 100,
      marking_type: "borde",
      avg_visible_continuity_pct: 94,
      frames_count: 10,
      is_simulated: true,
      model_name: "mock",
      model_version: "0.1.0",
    },
    {
      survey_id: "s3",
      run_id: "run3",
      segment_km_start: 10.0,
      segment_km_end: 10.1,
      segment_length_m: 100,
      marking_type: "borde",
      avg_visible_continuity_pct: 93,
      frames_count: 10,
      is_simulated: true,
      model_name: "mock",
      model_version: "0.1.0",
    },
  ],
};

describe("timeline comparison with 3 synthetic dates", () => {
  it("construye matriz cronológica y clasifica nuevas, persistentes, desaparecidas y cruce pintura+soporte", () => {
    const matrix = buildTimelineMatrix(THREE_DATE_PAYLOAD);
    expect(matrix.segmentKmStarts).toEqual([10, 10.1]);
    expect(matrix.cells[cellKey("s3", 10.1)].healthState).toBe("critico");
    expect(matrix.cells[cellKey("s3", 10.0)].healthState).toBe("bueno");

    const diff = compareTwoDates(matrix, "s1", "s3");
    const seg10 = diff.find((d) => d.segmentKmStart === 10.0)!;
    const seg101 = diff.find((d) => d.segmentKmStart === 10.1)!;

    expect(seg10.substrateCorrelation).toBe(false);
    expect(seg101.persistingCount).toBe(1); // fisura_longitudinal
    expect(seg101.newCount).toBe(2); // piel_de_cocodrilo + bache
    expect(seg101.disappearedCount).toBe(1); // parche
    expect(seg101.paintDeltaPct).toBe(-50); // 42 - 92
    expect(seg101.substrateCorrelation).toBe(true);
  });

  it("avisa cuando la distancia entre fotogramas antes/después supera el umbral configurable", () => {
    const frameA: NearestFrameCandidate = {
      frame_id: "f1",
      survey_id: "s1",
      run_id: "run1",
      storage_path: "org/s1/f1.jpg",
      is_uploaded_evidence: true,
      sha256: "a".repeat(64),
      chainage_km: 10.1,
      lat: -31.42,
      lon: -64.18,
      captured_at: null,
      width: 640,
      height: 360,
      chainage_diff_m: 1,
    };
    const frameNear: NearestFrameCandidate = {
      ...frameA,
      frame_id: "f2",
      survey_id: "s3",
      lat: -31.42003,
      lon: -64.18,
    };
    const frameFar: NearestFrameCandidate = {
      ...frameA,
      frame_id: "f3",
      survey_id: "s3",
      lat: -31.42025, // ~28 m
      lon: -64.18,
    };

    const nearEval = evaluateFrameDistanceWarning(frameA, frameNear, 10);
    expect(nearEval.exceedsThreshold).toBe(false);
    expect(nearEval.distanceM).toBeLessThan(10);

    const farEval = evaluateFrameDistanceWarning(frameA, frameFar, 10);
    expect(farEval.exceedsThreshold).toBe(true);
    expect(farEval.distanceM).toBeGreaterThan(20);
  });
});
