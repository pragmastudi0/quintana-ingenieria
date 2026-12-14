export interface TimelineSurveyInfo {
  id: string;
  survey_date: string;
  camera_model: string | null;
  km_from: number | null;
  km_to: number | null;
  direction: "ascendente" | "descendente";
  latest_run_id: string | null;
  is_simulated: boolean;
  run_status: string | null;
  model_name: string | null;
  model_version: string | null;
}

export interface TimelinePavementSegment {
  survey_id: string;
  segment_km_start: number;
  segment_km_end: number;
  total_observations: number;
  active_observations: number;
  validated_observations: number;
  has_simulated: boolean;
  by_class: Record<string, number>;
  by_validation: Record<string, number>;
}

// Auditoría M-12: además del borde (promedio de los lados evaluables) se informa cada lado.
export type PaintMarkingType = "borde" | "borde_izquierdo" | "borde_derecho" | "eje" | "otras";
// Tipos que entran al promedio de la celda (los lados ya están incluidos en «borde»).
const PAINT_AVERAGE_TYPES: ReadonlySet<PaintMarkingType> = new Set(["borde", "eje", "otras"]);

export interface TimelinePaintSegment {
  survey_id: string;
  run_id: string;
  segment_km_start: number;
  segment_km_end: number;
  segment_length_m: number;
  marking_type: PaintMarkingType;
  avg_visible_continuity_pct: number;
  frames_count: number;
  is_simulated: boolean;
  model_name: string;
  model_version: string;
}

import { computeConditionIndex, type IndexObservation, type SegmentIndex } from "@/lib/condition-index";

export interface TimelineValidatedObservation extends IndexObservation {
  survey_id: string;
  frame_id?: string;
  bbox?: { x1?: number; y1?: number; x2?: number; y2?: number; x?: number; y?: number; w?: number; h?: number } | null;
  frame_width?: number | null;
  frame_height?: number | null;
}

export interface RouteTimelinePayload {
  route: { id: string; code: string; name: string } | null;
  direction: "ascendente" | "descendente";
  segment_length_m: number;
  surveys: TimelineSurveyInfo[];
  pavement_segments: TimelinePavementSegment[];
  paint_segments: TimelinePaintSegment[];
  /** Observaciones validadas (confirmadas o corregidas) para el índice por tramo. */
  validated_observations?: TimelineValidatedObservation[];
}

export type CellHealthState = "sin_datos" | "bueno" | "atencion" | "critico";

export interface TimelineCell {
  surveyId: string;
  surveyDate: string;
  segmentKmStart: number;
  segmentKmEnd: number;
  activeObservations: number;
  validatedObservations: number;
  byClass: Record<string, number>;
  byValidation: Record<string, number>;
  paintContinuityAvg: number | null;
  paintByType: Partial<Record<PaintMarkingType, number>>;
  hasSimulated: boolean;
  healthState: CellHealthState;
  /** Índice de condición del tramo (solo observaciones validadas); null si no hay. */
  conditionIndex: SegmentIndex | null;
}

export interface TimelineMatrix {
  segmentLengthM: number;
  surveys: TimelineSurveyInfo[];
  segmentKmStarts: number[];
  cells: Record<string, TimelineCell>; // key: `${surveyId}:${segmentKmStart.toFixed(3)}`
}

export interface SegmentComparisonRow {
  segmentKmStart: number;
  segmentKmEnd: number;
  pavementNewByClass: Record<string, number>;
  pavementPersistingByClass: Record<string, number>;
  pavementDisappearedByClass: Record<string, number>;
  newCount: number;
  persistingCount: number;
  disappearedCount: number;
  pavementTotalB: number;
  paintContinuityA: number | null;
  paintContinuityB: number | null;
  paintDeltaPct: number | null;
  substrateCorrelation: boolean;
}

export interface NearestFrameCandidate {
  frame_id: string;
  survey_id: string;
  run_id: string;
  storage_path: string;
  is_uploaded_evidence: boolean;
  sha256: string;
  chainage_km: number;
  lat: number | null;
  lon: number | null;
  captured_at: string | null;
  width: number | null;
  height: number | null;
  chainage_diff_m: number;
}

export function cellKey(surveyId: string, segmentKmStart: number): string {
  return `${surveyId}:${Number(segmentKmStart).toFixed(3)}`;
}

function computeHealthState(
  activeObservations: number,
  paintAvg: number | null,
  hasData: boolean,
): CellHealthState {
  if (!hasData) return "sin_datos";
  const severePaintLoss = paintAvg !== null && paintAvg < 55;
  const moderatePaintLoss = paintAvg !== null && paintAvg < 75;
  if ((activeObservations >= 2 && moderatePaintLoss) || (activeObservations >= 1 && severePaintLoss)) {
    return "critico";
  }
  if (activeObservations > 0 || moderatePaintLoss) {
    return "atencion";
  }
  return "bueno";
}

export function buildTimelineMatrix(
  payload: RouteTimelinePayload,
  measuresById: Record<string, { largo_m?: number | null }> = {},
): TimelineMatrix {
  const segmentLengthM = payload.segment_length_m || 100;
  const stepKm = segmentLengthM / 1000;
  const binSet = new Set<number>();

  const pavByKey = new Map<string, TimelinePavementSegment>();
  for (const seg of payload.pavement_segments) {
    const start = Number(Number(seg.segment_km_start).toFixed(3));
    binSet.add(start);
    pavByKey.set(cellKey(seg.survey_id, start), seg);
  }

  const paintByKey = new Map<string, TimelinePaintSegment[]>();
  for (const p of payload.paint_segments) {
    const start = Number(Number(p.segment_km_start).toFixed(3));
    binSet.add(start);
    const key = cellKey(p.survey_id, start);
    const list = paintByKey.get(key) ?? [];
    list.push(p);
    paintByKey.set(key, list);
  }

  const indexByKey = new Map<string, SegmentIndex>();
  const validatedBySurvey = new Map<string, TimelineValidatedObservation[]>();
  for (const o of payload.validated_observations ?? []) {
    const list = validatedBySurvey.get(o.survey_id) ?? [];
    list.push(o);
    validatedBySurvey.set(o.survey_id, list);
  }
  for (const [surveyId, list] of validatedBySurvey) {
    for (const seg of computeConditionIndex(list, segmentLengthM, measuresById)) {
      binSet.add(seg.segmentKmStart);
      indexByKey.set(cellKey(surveyId, seg.segmentKmStart), seg);
    }
  }

  const segmentKmStarts = Array.from(binSet).sort((a, b) => a - b);
  const cells: Record<string, TimelineCell> = {};

  for (const survey of payload.surveys) {
    for (const segStart of segmentKmStarts) {
      const key = cellKey(survey.id, segStart);
      const pav = pavByKey.get(key);
      const paintRows = paintByKey.get(key) ?? [];

      const activeObservations = pav ? Number(pav.active_observations) : 0;
      const validatedObservations = pav ? Number(pav.validated_observations) : 0;
      const paintByType: Partial<Record<PaintMarkingType, number>> = {};
      let paintSum = 0;
      let paintCount = 0;
      let paintSim = false;
      for (const row of paintRows) {
        const val = Number(row.avg_visible_continuity_pct);
        paintByType[row.marking_type] = val;
        if (PAINT_AVERAGE_TYPES.has(row.marking_type)) {
          paintSum += val;
          paintCount += 1;
        }
        if (row.is_simulated) paintSim = true;
      }
      const paintContinuityAvg =
        paintCount > 0 ? Number((paintSum / paintCount).toFixed(2)) : null;
      const hasData = Boolean(pav) || paintRows.length > 0;

      cells[key] = {
        surveyId: survey.id,
        surveyDate: survey.survey_date,
        segmentKmStart: segStart,
        segmentKmEnd: Number((segStart + stepKm).toFixed(3)),
        activeObservations,
        validatedObservations,
        byClass: pav?.by_class ?? {},
        byValidation: pav?.by_validation ?? {},
        paintContinuityAvg,
        paintByType,
        hasSimulated: Boolean(pav?.has_simulated) || paintSim || survey.is_simulated,
        healthState: computeHealthState(
          activeObservations,
          paintContinuityAvg,
          hasData,
        ),
        conditionIndex: indexByKey.get(key) ?? null,
      };
    }
  }

  return {
    segmentLengthM,
    surveys: payload.surveys,
    segmentKmStarts,
    cells,
  };
}

export function compareTwoDates(
  matrix: TimelineMatrix,
  surveyIdA: string,
  surveyIdB: string,
  options?: { paintWorsenDeltaThresholdPct?: number },
): SegmentComparisonRow[] {
  const worsenThreshold = options?.paintWorsenDeltaThresholdPct ?? -5;
  const rows: SegmentComparisonRow[] = [];
  const stepKm = matrix.segmentLengthM / 1000;

  for (const segStart of matrix.segmentKmStarts) {
    const cellA = matrix.cells[cellKey(surveyIdA, segStart)];
    const cellB = matrix.cells[cellKey(surveyIdB, segStart)];

    const classes = new Set<string>([
      ...Object.keys(cellA?.byClass ?? {}),
      ...Object.keys(cellB?.byClass ?? {}),
    ]);

    const pavementNewByClass: Record<string, number> = {};
    const pavementPersistingByClass: Record<string, number> = {};
    const pavementDisappearedByClass: Record<string, number> = {};
    let newCount = 0;
    let persistingCount = 0;
    let disappearedCount = 0;

    for (const cls of classes) {
      const aCount = Number(cellA?.byClass?.[cls] ?? 0);
      const bCount = Number(cellB?.byClass?.[cls] ?? 0);
      const persisting = Math.min(aCount, bCount);
      const added = Math.max(0, bCount - aCount);
      const gone = Math.max(0, aCount - bCount);
      if (persisting > 0) pavementPersistingByClass[cls] = persisting;
      if (added > 0) pavementNewByClass[cls] = added;
      if (gone > 0) pavementDisappearedByClass[cls] = gone;
      persistingCount += persisting;
      newCount += added;
      disappearedCount += gone;
    }

    const paintA = cellA?.paintContinuityAvg ?? null;
    const paintB = cellB?.paintContinuityAvg ?? null;
    const paintDeltaPct =
      paintA !== null && paintB !== null
        ? Number((paintB - paintA).toFixed(2))
        : null;

    const pavementTotalB = cellB?.activeObservations ?? 0;
    const paintWorsened =
      paintDeltaPct !== null && paintDeltaPct <= worsenThreshold;
    const substrateCorrelation = paintWorsened && pavementTotalB > 0;

    rows.push({
      segmentKmStart: segStart,
      segmentKmEnd: Number((segStart + stepKm).toFixed(3)),
      pavementNewByClass,
      pavementPersistingByClass,
      pavementDisappearedByClass,
      newCount,
      persistingCount,
      disappearedCount,
      pavementTotalB,
      paintContinuityA: paintA,
      paintContinuityB: paintB,
      paintDeltaPct,
      substrateCorrelation,
    });
  }

  return rows;
}

export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function evaluateFrameDistanceWarning(
  frameA: NearestFrameCandidate | null,
  frameB: NearestFrameCandidate | null,
  maxDistanceM = 10,
): { distanceM: number | null; exceedsThreshold: boolean } {
  if (!frameA || !frameB) {
    return { distanceM: null, exceedsThreshold: false };
  }
  let distanceM: number;
  if (
    frameA.lat !== null &&
    frameA.lon !== null &&
    frameB.lat !== null &&
    frameB.lon !== null
  ) {
    distanceM = Number(
      haversineMeters(frameA.lat, frameA.lon, frameB.lat, frameB.lon).toFixed(2),
    );
  } else {
    distanceM = Number(
      (Math.abs(frameA.chainage_km - frameB.chainage_km) * 1000).toFixed(2),
    );
  }
  return {
    distanceM,
    exceedsThreshold: distanceM > maxDistanceM,
  };
}
