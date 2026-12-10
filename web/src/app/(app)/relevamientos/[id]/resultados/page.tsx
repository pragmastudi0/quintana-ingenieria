import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type {
  CalibrationMilestoneRow,
  CalibrationVersionRow,
} from "@/components/ChainageReferenceStep";
import type { IndicatorClassOption } from "@/components/ObservationEvidenceCard";
import type { ExistingRunRow } from "@/components/ProcessingRunsPanel";
import { SurveyResultsWorkspace } from "@/components/SurveyResultsWorkspace";
import type { ChainageDirection } from "@/lib/chainage";
import type {
  ObservationMapRow,
  ObservationValidationRow,
  TrackLineGeoJson,
} from "@/lib/export";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { canValidate, getOrgRole } from "@/lib/roles";
import { createClient } from "@/lib/supabase/server";
import { normalizeTiers } from "@/lib/review";
import { loadMeasures, type MeasurableObservation } from "@/lib/measures-server";

export const dynamic = "force-dynamic";

export default async function SurveyResultsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!isSupabaseConfigured()) {
    redirect("/panel");
  }

  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: survey } = await supabase
    .from("surveys")
    .select(
      "id, org_id, direction, survey_date, external_gps_path, gps_time_offset_seconds, routes(code, name)",
    )
    .eq("id", id)
    .maybeSingle();

  if (!survey) {
    notFound();
  }

  const role = await getOrgRole(supabase, user.id, survey.org_id);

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
    supabase
      .from("observations_map_view")
      .select("*")
      .eq("survey_id", survey.id),
    supabase
      .from("indicator_classes")
      .select("code, label_es")
      .eq("is_active", true)
      .order("code", { ascending: true }),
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
    supabase
      .from("survey_videos")
      .select("id, storage_path")
      .eq("survey_id", survey.id)
      .eq("upload_status", "uploaded"),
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

  let playerVideoUrl: string | null = null;
  let isDerivativeVideo = false;
  let playerDuration: number | null =
    videos?.[0]?.duration_seconds !== null &&
    videos?.[0]?.duration_seconds !== undefined
      ? Number(videos[0].duration_seconds)
      : null;

  if (derivatives?.[0]?.storage_path) {
    const { data: signedDeriv } = await supabase.storage
      .from("survey-derivatives")
      .createSignedUrl(derivatives[0].storage_path, 3600);
    if (signedDeriv?.signedUrl) {
      playerVideoUrl = signedDeriv.signedUrl;
      isDerivativeVideo = true;
      if (derivatives[0].duration_seconds !== null) {
        playerDuration = Number(derivatives[0].duration_seconds);
      }
    }
  } else if (videos?.[0]?.storage_path) {
    const { data: signedOrig } = await supabase.storage
      .from("survey-videos")
      .createSignedUrl(videos[0].storage_path, 3600);
    playerVideoUrl = signedOrig?.signedUrl ?? null;
  }

  let gpxText: string | null = null;
  if (survey.external_gps_path) {
    const { data: gpxBlob } = await supabase.storage
      .from("survey-gps")
      .download(survey.external_gps_path);
    if (gpxBlob) {
      gpxText = await gpxBlob.text();
    }
  }

  const rawCal = calibrations?.[0];
  const activeCalibration: CalibrationVersionRow | null = rawCal
    ? {
        id: rawCal.id,
        version: rawCal.version,
        is_active: rawCal.is_active,
        direction: rawCal.direction as ChainageDirection,
        calibration_mode: rawCal.calibration_mode as
          | "single_milestone"
          | "two_milestones",
        correction_factor: Number(rawCal.correction_factor),
        gps_time_offset_seconds: Number(rawCal.gps_time_offset_seconds),
        suggested_offset_seconds:
          rawCal.suggested_offset_seconds !== null
            ? Number(rawCal.suggested_offset_seconds)
            : null,
        sync_assumed_start: Boolean(rawCal.sync_assumed_start),
        warnings: Array.isArray(rawCal.warnings)
          ? (rawCal.warnings as string[])
          : [],
        route_comparison: (rawCal.route_comparison ?? null) as
          | CalibrationVersionRow["route_comparison"]
          | null,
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
  const measuresById = await loadMeasures(
    supabase,
    (obs ?? []) as unknown as MeasurableObservation[],
  );

  const route = Array.isArray(survey.routes) ? survey.routes[0] : survey.routes;
  const routeLabel = route ? `${route.code} · ${route.name}` : "Relevamiento";

  return (
    <div className="min-h-screen bg-[#F8F7F4]">
      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="text-sm text-[#526066]">
            <Link href="/panel" className="hover:text-[#0F3D4C]">
              Panel
            </Link>{" "}
            /{" "}
            <Link href="/relevamientos" className="hover:text-[#0F3D4C]">
              Relevamientos
            </Link>{" "}
            /{" "}
            <Link
              href={`/relevamientos/${survey.id}`}
              className="hover:text-[#0F3D4C]"
            >
              {route ? route.code : "Detalle"}
            </Link>{" "}
            / <span className="font-medium text-[#162328]">Resultados</span>
          </div>
          <span className="text-xs text-[#526066]">{user.email}</span>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-8">
        <SurveyResultsWorkspace
          canValidate={canValidate(role)}
          surveyId={survey.id}
          routeLabel={routeLabel}
          runs={(runs ?? []) as ExistingRunRow[]}
          initialObservations={(obs ?? []) as ObservationMapRow[]}
          initialValidations={(validations ?? []) as ObservationValidationRow[]}
          indicatorClasses={(classes ?? []) as IndicatorClassOption[]}
          trackGeoJson={(trackGeoJson as TrackLineGeoJson | null) ?? null}
          direction={
            (survey.direction === "descendente"
              ? "descendente"
              : "ascendente") as ChainageDirection
          }
          gpsOffsetSeconds={Number(survey.gps_time_offset_seconds ?? 0)}
          durationSeconds={playerDuration}
          videoUrl={playerVideoUrl}
          isDerivativeVideo={isDerivativeVideo}
          gpxText={gpxText}
          activeCalibration={activeCalibration}
          confidenceTiers={normalizeTiers(tiersRaw)}
          videoUrlsById={videoUrlsById}
          measuresById={measuresById}
        />
      </main>
    </div>
  );
}
