import type { CriticalSegment } from "@/components/home/EngineerHome";
import { buildTimelineMatrix, compareTwoDates, type RouteTimelinePayload } from "@/lib/timeline";

/** Tramos donde, entre los dos últimos relevamientos, empeoró la pintura y hay deterioros. */
export function criticalSegmentsFrom(payload: RouteTimelinePayload, routeLabel: string): CriticalSegment[] {
  if (!payload.route || payload.surveys.length < 2) return [];
  const sorted = [...payload.surveys].sort((a, b) => a.survey_date.localeCompare(b.survey_date));
  const [a, b] = sorted.slice(-2);
  const matrix = buildTimelineMatrix(payload);
  return compareTwoDates(matrix, a.id, b.id)
    .filter((r) => r.substrateCorrelation)
    .map((r) => ({
      routeId: payload.route!.id,
      routeLabel,
      direction: payload.direction,
      kmStart: r.segmentKmStart,
      kmEnd: r.segmentKmEnd,
      paintDeltaPct: r.paintDeltaPct,
      pavementCount: r.pavementTotalB,
    }));
}
