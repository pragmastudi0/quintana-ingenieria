import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { SurveyResultsWorkspace } from "@/components/SurveyResultsWorkspace";
import { SurveyTabs } from "@/components/survey/SurveyTabs";
import { parseSurveyTab } from "@/lib/survey-tabs";
import { Card, CardTitle } from "@/components/ui/Card";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatusChip } from "@/components/ui/StatusChip";
import { canValidate } from "@/lib/roles";
import { simpleSurveyStatus } from "@/lib/survey-status";
import { loadSurveyResults } from "@/lib/survey-results-server";
import type {
  CalibrationMilestoneRow,
  CalibrationVersionRow,
} from "@/components/ChainageReferenceStep";
import {
  SurveyUploadWorkspace,
  type ExistingVideoRow,
  type SurveyQualityConfig,
} from "@/components/SurveyUploadWorkspace";
import type {
  ExistingRunRow,
  ProcessingEventRow,
  ProcessingJobRow,
  VideoDerivativeSummary,
} from "@/components/ProcessingRunsPanel";
import type { ChainageDirection } from "@/lib/chainage";
import { formatChainageLabel } from "@/lib/domain";
import { MARKING_TYPE_LABELS } from "@/lib/warranties";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";
import { labeledVideoDownloadName } from "@/lib/video-files";

export const dynamic = "force-dynamic";

export default async function SurveyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ paso?: string; tab?: string }>;
}) {
  if (!isSupabaseConfigured()) {
    redirect("/panel");
  }

  const { id } = await params;
  const query = (await searchParams) ?? {};
  const pasoParam = Number(query.paso);
  const initialStep =
    pasoParam === 1 || pasoParam === 2 || pasoParam === 3 || pasoParam === 4
      ? pasoParam
      : undefined;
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
      "id, org_id, route_id, km_from, km_to, direction, survey_date, camera_model, gps_source, external_gps_path, gps_time_offset_seconds, quality_config, routes(code, name)",
    )
    .eq("id", id)
    .maybeSingle();

  if (!survey) {
    notFound();
  }

  const { data: videos } = await supabase
    .from("survey_videos")
    .select(
      "id, chapter_index, recording_group_id, original_filename, file_size_bytes, sha256, duration_seconds, width, height, storage_path, upload_status, recorded_at, codec, created_at",
    )
    .eq("survey_id", survey.id)
    .order("chapter_index", { ascending: true });

  const { data: runs } = await supabase
    .from("processing_runs")
    .select(
      "id, video_id, pipeline_version, model_name, model_version, is_simulated, license_status, status, frames_extracted, frames_discarded, detections_count, processing_ms_total, avg_ms_per_frame, quality_summary, started_at, completed_at, created_at",
    )
    .eq("survey_id", survey.id)
    .order("created_at", { ascending: false });

  const runIds = (runs ?? []).map((r) => r.id);
  const { data: jobs } =
    runIds.length > 0
      ? await supabase
          .from("processing_jobs")
          .select(
            "id, run_id, video_id, job_type, segment_index, segment_start_seconds, segment_end_seconds, status, attempts, max_attempts, progress_pct, error_message, locked_by",
          )
          .in("run_id", runIds)
          .order("segment_index", { ascending: true })
      : { data: [] };

  const { data: events } =
    runIds.length > 0
      ? await supabase
          .from("processing_events")
          .select("id, run_id, from_status, to_status, message, created_at")
          .in("run_id", runIds)
          .order("created_at", { ascending: true })
      : { data: [] };

  const { data: linkedWorksRows } = await supabase
    .from("survey_marking_works")
    .select(
      "linked_automatically, marking_works(id, marking_type, material, km_from, km_to, executed_at, warranty_ends_at, responsible)",
    )
    .eq("survey_id", survey.id);

  const [{ data: rawCalibrations }, { data: rawDerivatives }] =
    await Promise.all([
      supabase
        .from("survey_chainage_calibrations")
        .select(
          "id, version, is_active, direction, calibration_mode, correction_factor, gps_time_offset_seconds, suggested_offset_seconds, sync_assumed_start, warnings, route_comparison, created_at, survey_reference_milestones(id, slot, km, method, video_time_seconds, ahead_offset_meters, track_distance_m, snapshot_storage_path, snapshot_sha256)",
        )
        .eq("survey_id", survey.id)
        .order("version", { ascending: false }),
      supabase
        .from("video_derivatives")
        .select(
          "id, run_id, source_video_id, source_sha256, calibration_id, derivative_type, storage_path, sha256, file_size_bytes, width, height, duration_seconds, crf, encoding_ms, created_at",
        )
        .eq("survey_id", survey.id)
        .order("created_at", { ascending: false }),
    ]);

  const initialCalibrations: CalibrationVersionRow[] = (
    rawCalibrations ?? []
  ).map((c) => ({
    id: c.id,
    version: c.version,
    is_active: c.is_active,
    direction: c.direction as ChainageDirection,
    calibration_mode: c.calibration_mode as
      | "single_milestone"
      | "two_milestones",
    correction_factor: Number(c.correction_factor),
    gps_time_offset_seconds: Number(c.gps_time_offset_seconds),
    suggested_offset_seconds:
      c.suggested_offset_seconds !== null
        ? Number(c.suggested_offset_seconds)
        : null,
    sync_assumed_start: Boolean(c.sync_assumed_start),
    warnings: Array.isArray(c.warnings) ? (c.warnings as string[]) : [],
    route_comparison: (c.route_comparison ?? null) as
      | CalibrationVersionRow["route_comparison"]
      | null,
    created_at: c.created_at,
    milestones: Array.isArray(c.survey_reference_milestones)
      ? (c.survey_reference_milestones as CalibrationMilestoneRow[])
      : [],
  }));

  const initialDerivatives: VideoDerivativeSummary[] = await Promise.all(
    (rawDerivatives ?? []).map(async (d) => {
      const { data: urlData } = await supabase.storage
        .from("survey-derivatives")
        .createSignedUrl(d.storage_path, 3600, { download: labeledVideoDownloadName(d.created_at) });
      return {
        ...(d as unknown as VideoDerivativeSummary),
        signed_url: urlData?.signedUrl ?? null,
      };
    }),
  );

  let initialGpxText: string | null = null;
  if (survey.external_gps_path) {
    const { data: gpxBlob } = await supabase.storage
      .from("survey-gps")
      .download(survey.external_gps_path);
    if (gpxBlob) {
      initialGpxText = await gpxBlob.text();
    }
  }

  let initialPrimaryVideoUrl: string | null = null;
  const firstUploaded = (videos ?? []).find(
    (v) => v.upload_status === "uploaded",
  );
  if (firstUploaded) {
    const { data: vUrl } = await supabase.storage
      .from("survey-videos")
      .createSignedUrl(firstUploaded.storage_path, 3600);
    initialPrimaryVideoUrl = vUrl?.signedUrl ?? null;
  }

  const route = Array.isArray(survey.routes) ? survey.routes[0] : survey.routes;

  const [{ data: membership }, { data: orgRoutes }] = await Promise.all([
    supabase
      .from("organization_members")
      .select("role")
      .eq("org_id", survey.org_id)
      .eq("user_id", user.id)
      .maybeSingle(),
    supabase
      .from("routes")
      .select("id, code, name")
      .eq("org_id", survey.org_id)
      .order("code", { ascending: true }),
  ]);
  const role = membership?.role ?? null;
  const isAdmin = role === "admin";
  const routeLabel = route ? `${route.code} · ${route.name}` : "Relevamiento";
  const status = simpleSurveyStatus({ videos: videos ?? [], runs: runs ?? [] });
  const direction = (survey.direction === "descendente" ? "descendente" : "ascendente") as ChainageDirection;

  const uploadProps = {
    orgId: survey.org_id,
    surveyId: survey.id,
    initialDirection: direction,
    initialVideos: (videos ?? []) as ExistingVideoRow[],
    initialRuns: (runs ?? []) as ExistingRunRow[],
    initialJobs: (jobs ?? []) as ProcessingJobRow[],
    initialEvents: (events ?? []) as ProcessingEventRow[],
    initialCalibrations,
    initialDerivatives,
    initialGpsSource: survey.gps_source,
    initialExternalGpsPath: survey.external_gps_path,
    initialGpxText,
    initialPrimaryVideoUrl,
    initialPrimaryVideoId: firstUploaded?.id ?? null,
    initialGpsTimeOffsetSeconds: Number(survey.gps_time_offset_seconds ?? 0),
    initialQualityConfig: (survey.quality_config ?? {}) as SurveyQualityConfig,
    isAdmin,
    routes: orgRoutes ?? [],
    surveyInfo: {
      routeId: survey.route_id,
      routeLabel,
      direction,
      surveyDate: survey.survey_date,
    },
  };

  const header = (
    <PageHeader
      back={{ href: "/relevamientos", label: "Relevamientos" }}
      title={routeLabel}
      status={<StatusChip status={status.key} label={status.label} tone={status.tone} />}
      subtitle={
        <>
          <span className="capitalize">{survey.direction}</span> · {survey.survey_date}
          {survey.km_from !== null || survey.km_to !== null ? (
            <span className="num">
              {` · Progresiva (km) ${formatChainageLabel(survey.km_from, true).replace(/^km /, "")} → ${formatChainageLabel(survey.km_to, true).replace(/^km /, "")}`}
            </span>
          ) : null}
        </>
      }
    />
  );

  // Asistente: al pedir un paso (?paso=N) o mientras el relevamiento no se procesó.
  if (initialStep || (runs ?? []).length === 0) {
    return (
      <div className="mx-auto max-w-3xl">
        {header}
        <SurveyUploadWorkspace {...uploadProps} initialStep={initialStep} section="wizard" />
      </div>
    );
  }

  const results = await loadSurveyResults(supabase, survey, initialGpxText);
  const resultsProps = {
    canValidate: canValidate(role),
    surveyId: survey.id,
    routeLabel,
    runs: results.runs,
    initialObservations: results.observations,
    initialValidations: results.validations,
    indicatorClasses: results.indicatorClasses,
    trackGeoJson: results.trackGeoJson,
    direction,
    gpsOffsetSeconds: Number(survey.gps_time_offset_seconds ?? 0),
    durationSeconds: results.durationSeconds,
    videoUrl: results.videoUrl,
    isDerivativeVideo: results.isDerivativeVideo,
    gpxText: results.gpxText,
    activeCalibration: results.activeCalibration,
    confidenceTiers: results.confidenceTiers,
    videoUrlsById: results.videoUrlsById,
    measuresById: results.measuresById,
  };

  // Descargas de la pestaña Archivos (URL firmadas con nombre de archivo).
  const videoDownloadUrls: Record<string, string> = {};
  await Promise.all(
    (videos ?? [])
      .filter((v) => v.upload_status === "uploaded")
      .map(async (v) => {
        const { data } = await supabase.storage
          .from("survey-videos")
          .createSignedUrl(v.storage_path, 3600, { download: v.original_filename });
        if (data?.signedUrl) videoDownloadUrls[v.id] = data.signedUrl;
      }),
  );
  let gpxDownloadUrl: string | null = null;
  let gpxFileInfo: { sizeBytes: number | null; createdAt: string | null } | null = null;
  if (survey.external_gps_path) {
    const slash = survey.external_gps_path.lastIndexOf("/");
    const folder = survey.external_gps_path.slice(0, slash);
    const base = survey.external_gps_path.slice(slash + 1);
    const [{ data: signed }, { data: listed }] = await Promise.all([
      supabase.storage
        .from("survey-gps")
        .createSignedUrl(survey.external_gps_path, 3600, { download: base.replace(/^[0-9a-f-]{36}-/i, "") }),
      supabase.storage.from("survey-gps").list(folder, { search: base, limit: 1 }),
    ]);
    gpxDownloadUrl = signed?.signedUrl ?? null;
    const obj = listed?.find((o) => o.name === base);
    gpxFileInfo = {
      sizeBytes: typeof obj?.metadata?.size === "number" ? obj.metadata.size : initialGpxText ? new Blob([initialGpxText]).size : null,
      createdAt: obj?.created_at ?? null,
    };
  }

  const pendingCount = results.observations.filter((o) => o.validation_status === "detectado_por_ia").length;

  return (
    <div className="mx-auto max-w-6xl">
      {header}
      <SurveyTabs
        surveyId={survey.id}
        initialTab={parseSurveyTab(query.tab)}
        pendingCount={pendingCount}
        panes={{
          resumen: (
            <div className="space-y-6">
              <SurveyResultsWorkspace {...resultsProps} section="summary" />
              <SurveyUploadWorkspace {...uploadProps} section="resumen" />
              {linkedWorksRows && linkedWorksRows.length > 0 && (
                <Card>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle>Trabajos de demarcación cubiertos ({linkedWorksRows.length})</CardTitle>
                    <Link href="/demarcacion" className="text-sm font-semibold text-primary hover:underline">
                      Ver garantías
                    </Link>
                  </div>
                  <ul className="mt-3 space-y-1 text-sm text-ink">
                    {linkedWorksRows.map((row, idx) => {
                      const work = Array.isArray(row.marking_works) ? row.marking_works[0] : row.marking_works;
                      if (!work) return null;
                      return (
                        <li key={work.id ?? idx}>
                          <strong>{MARKING_TYPE_LABELS[work.marking_type] ?? work.marking_type}</strong> ({work.material}) ·{" "}
                          <span className="num">
                            Progresiva (km) {Number(work.km_from).toFixed(3).replace(".", ",")} →{" "}
                            {Number(work.km_to).toFixed(3).replace(".", ",")}
                          </span>{" "}
                          · Garantía hasta {work.warranty_ends_at} · {work.responsible}
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              )}
            </div>
          ),
          video: <SurveyResultsWorkspace {...resultsProps} section="video" />,
          deterioros: <SurveyResultsWorkspace {...resultsProps} section="deterioros" />,
          archivos: (
            <div className="space-y-6">
              <SurveyUploadWorkspace
                {...uploadProps}
                section="archivos"
                videoDownloadUrls={videoDownloadUrls}
                gpxDownloadUrl={gpxDownloadUrl}
                gpxFileInfo={gpxFileInfo}
              />
              <Card>
                <CardTitle>Deterioros detectados</CardTitle>
                <p className="mt-1 mb-3 text-sm text-ink-muted">
                  Planilla para Excel y mapa para programas de mapas (SIG), con todos los deterioros del análisis.
                </p>
                <SurveyResultsWorkspace {...resultsProps} section="export" />
              </Card>
            </div>
          ),
          tecnico: <SurveyUploadWorkspace {...uploadProps} section="tecnico" />,
        }}
      />
    </div>
  );
}
