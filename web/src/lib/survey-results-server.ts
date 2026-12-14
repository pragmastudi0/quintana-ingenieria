// Solo para código de servidor (lo usan páginas del App Router).
import type { CalibrationMilestoneRow, CalibrationVersionRow } from "@/components/ChainageReferenceStep";
import type { IndicatorClassOption } from "@/components/ObservationEvidenceCard";
import type { ExistingRunRow } from "@/components/ProcessingRunsPanel";
import type { ChainageDirection } from "@/lib/chainage";
import type { ObservationMapRow, ObservationValidationRow, TrackLineGeoJson } from "@/lib/export";
import { loadMeasures, type MeasurableObservation } from "@/lib/measures-server";
import type { MeasuresResult } from "@/lib/measures";
import { normalizeTiers, type ConfidenceTiers } from "@/lib/review";
import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

export interface SurveyResultsData {
  runs: ExistingRunRow[];
  observations: ObservationMapRow[];
  validations: ObservationValidationRow[];
  indicatorClasses: IndicatorClassOption[];
  trackGeoJson: TrackLineGeoJson | null;
  videoUrl: string | null;
  isDerivativeVideo: boolean;
  durationSeconds: number | null;
  gpxText: string | null;
  activeCalibration: CalibrationVersionRow | null;
  confidenceTiers: ConfidenceTiers;
  videoUrlsById: Record<string, string>;
  measuresById: Record<string, MeasuresResult>;
}

/** Datos de resultados y validación de un relevamiento (lo que antes cargaba /resultados). */
export async function loadSurveyResults(
  supabase: Supabase,
  survey: { id: string; org_id: string; external_gps_path: string | null },
  gpxTextAlready: string | null = null,
): Promise<SurveyResultsData> {
  const [
    { data: runs },
    { data: obs },
    { data: classes },
    { data: trackGeoJson },
    { data: videos },
    { data: derivatives },
    { data: calibrations },
    { data: tiersRaw },
    { data: allVideos },
  ] = await Promise.all([
    supabase
      .from("processing_runs")
      .select(
        "id, video_id, pipeline_version, model_name, model_version, is_simulated, license_status, status, frames_extracted, frames_discarded, detections_count, processing_ms_total, avg_ms_per_frame, quality_summary, started_at, completed_at, created_at",
      )
      .eq("survey_id", survey.id)
      .order("created_at", { ascending: false }),
    supabase.from("observations_map_view").select("*").eq("survey_id", survey.id),
    supabase.from("indicator_classes").select("code, label_es").eq("is_active", true).order("code", { ascending: true }),
    supabase.rpc("get_survey_track_geojson", { p_survey_id: survey.id }),
    supabase
      .from("survey_videos")
      .select("id, storage_path, duration_seconds")
      .eq("survey_id", survey.id)
      .eq("upload_status", "uploaded")
      .order("chapter_index", { ascending: true })
      .limit(1),
    supabase
      .from("video_derivatives")
      .select("id, storage_path, duration_seconds")
      .eq("survey_id", survey.id)
      .eq("derivative_type", "labeled_1080p_h264")
      .order("created_at", { ascending: false })
      .limit(1),
    supabase
      .from("survey_chainage_calibrations")
      .select(
        "id, version, is_active, direction, calibration_mode, correction_factor, gps_time_offset_seconds, suggested_offset_seconds, sync_assumed_start, warnings, route_comparison, created_at, survey_reference_milestones(id, slot, km, method, video_time_seconds, ahead_offset_meters, track_distance_m, snapshot_storage_path, snapshot_sha256)",
      )
      .eq("survey_id", survey.id)
      .eq("is_active", true)
      .limit(1),
    supabase.rpc("get_confidence_tiers", { p_org_id: survey.org_id }),
    supabase.from("survey_videos").select("id, storage_path").eq("survey_id", survey.id).eq("upload_status", "uploaded"),
  ]);

  // Mini-video de 2 s de la revisión rápida: el original de cada capítulo.
  const videoUrlsById: Record<string, string> = {};
  const videoRows = (allVideos ?? []) as Array<{ id: string; storage_path: string }>;
  if (videoRows.length > 0) {
    const { data: signedVideos } = await supabase.storage
      .from("survey-videos")
      .createSignedUrls(
        videoRows.map((v) => v.storage_path),
        3600,
      );
    for (const v of videoRows) {
      const hit = (signedVideos ?? []).find((sv) => sv.path === v.storage_path);
      if (hit?.signedUrl) videoUrlsById[v.id] = hit.signedUrl;
    }
  }

  let videoUrl: string | null = null;
  let isDerivativeVideo = false;
  let durationSeconds: number | null =
    videos?.[0]?.duration_seconds !== null && videos?.[0]?.duration_seconds !== undefined
      ? Number(videos[0].duration_seconds)
      : null;
  if (derivatives?.[0]?.storage_path) {
    const { data: signedDeriv } = await supabase.storage
      .from("survey-derivatives")
      .createSignedUrl(derivatives[0].storage_path, 3600);
    if (signedDeriv?.signedUrl) {
      videoUrl = signedDeriv.signedUrl;
      isDerivativeVideo = true;
      if (derivatives[0].duration_seconds !== null) durationSeconds = Number(derivatives[0].duration_seconds);
    }
  } else if (videos?.[0]?.storage_path) {
    const { data: signedOrig } = await supabase.storage.from("survey-videos").createSignedUrl(videos[0].storage_path, 3600);
    videoUrl = signedOrig?.signedUrl ?? null;
  }

  let gpxText = gpxTextAlready;
  if (gpxText === null && survey.external_gps_path) {
    const { data: gpxBlob } = await supabase.storage.from("survey-gps").download(survey.external_gps_path);
    if (gpxBlob) gpxText = await gpxBlob.text();
  }

  const rawCal = calibrations?.[0];
  const activeCalibration: CalibrationVersionRow | null = rawCal
    ? {
        id: rawCal.id,
        version: rawCal.version,
        is_active: rawCal.is_active,
        direction: rawCal.direction as ChainageDirection,
        calibration_mode: rawCal.calibration_mode as "single_milestone" | "two_milestones",
        correction_factor: Number(rawCal.correction_factor),
        gps_time_offset_seconds: Number(rawCal.gps_time_offset_seconds),
        suggested_offset_seconds: rawCal.suggested_offset_seconds !== null ? Number(rawCal.suggested_offset_seconds) : null,
        sync_assumed_start: Boolean(rawCal.sync_assumed_start),
        warnings: Array.isArray(rawCal.warnings) ? (rawCal.warnings as string[]) : [],
        route_comparison: (rawCal.route_comparison ?? null) as CalibrationVersionRow["route_comparison"] | null,
        created_at: rawCal.created_at,
        milestones: Array.isArray(rawCal.survey_reference_milestones)
          ? (rawCal.survey_reference_milestones as CalibrationMilestoneRow[])
          : [],
      }
    : null;

  const obsIds = (obs ?? []).map((o: { id: string }) => o.id);
  const { data: validations } =
    obsIds.length > 0
      ? await supabase
          .from("observation_validations")
          .select("*")
          .in("observation_id", obsIds)
          .order("validated_at", { ascending: false })
      : { data: [] };

  // Medidas estimadas (solo donde el fotograma tiene las dos líneas del carril).
  const measuresById = await loadMeasures(supabase, (obs ?? []) as unknown as MeasurableObservation[]);

  return {
    runs: (runs ?? []) as ExistingRunRow[],
    observations: (obs ?? []) as ObservationMapRow[],
    validations: (validations ?? []) as ObservationValidationRow[],
    indicatorClasses: (classes ?? []) as IndicatorClassOption[],
    trackGeoJson: (trackGeoJson as TrackLineGeoJson | null) ?? null,
    videoUrl,
    isDerivativeVideo,
    durationSeconds,
    gpxText,
    activeCalibration,
    confidenceTiers: normalizeTiers(tiersRaw),
    videoUrlsById,
    measuresById,
  };
}
