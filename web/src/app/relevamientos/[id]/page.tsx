import Link from "next/link";
import { notFound, redirect } from "next/navigation";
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

export const dynamic = "force-dynamic";

export default async function SurveyDetailPage({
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
      "id, org_id, km_from, km_to, direction, survey_date, camera_model, gps_source, external_gps_path, gps_time_offset_seconds, quality_config, routes(code, name)",
    )
    .eq("id", id)
    .maybeSingle();

  if (!survey) {
    notFound();
  }

  const { data: videos } = await supabase
    .from("survey_videos")
    .select(
      "id, chapter_index, recording_group_id, original_filename, file_size_bytes, sha256, duration_seconds, width, height, storage_path, upload_status",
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
        .createSignedUrl(d.storage_path, 3600);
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

  return (
    <div className="min-h-screen bg-[#F8F7F4]">
      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-6 py-4">
          <div className="text-sm text-[#526066]">
            <Link href="/panel" className="hover:text-[#0F3D4C]">
              Panel
            </Link>{" "}
            /{" "}
            <Link href="/relevamientos" className="hover:text-[#0F3D4C]">
              Relevamientos
            </Link>{" "}
            /{" "}
            <span className="font-medium text-[#162328]">
              {route ? route.code : "Detalle"}
            </span>
          </div>
          <span className="text-xs text-[#526066]">{user.email}</span>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-6 py-8">
        <section className="rounded-2xl border border-[#DFDBD2] bg-white p-6 shadow-sm">
          <h1 className="text-xl font-semibold text-[#162328]">
            {route ? `${route.code} · ${route.name}` : "Relevamiento"}
          </h1>
          <div className="mt-3 grid gap-3 text-xs text-[#526066] sm:grid-cols-2 md:grid-cols-4">
            <div>
              <p className="font-semibold text-[#162328]">Sentido</p>
              <p className="capitalize">{survey.direction}</p>
            </div>
            <div>
              <p className="font-semibold text-[#162328]">Progresivas</p>
              <p>
                {survey.km_from !== null || survey.km_to !== null
                  ? `${formatChainageLabel(survey.km_from, true)} → ${formatChainageLabel(survey.km_to, true)}`
                  : "Sin rango definido"}
              </p>
            </div>
            <div>
              <p className="font-semibold text-[#162328]">Fecha y GPS</p>
              <p>
                {survey.survey_date} · {survey.gps_source.toUpperCase()} (
                {survey.gps_time_offset_seconds} s)
              </p>
            </div>
            <div>
              <p className="font-semibold text-[#162328]">Cámara</p>
              <p>{survey.camera_model || "No especificada"}</p>
            </div>
          </div>

          {linkedWorksRows && linkedWorksRows.length > 0 && (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wider text-emerald-950">
                  Trabajos de demarcación cubiertos ({linkedWorksRows.length})
                </p>
                <Link
                  href="/demarcacion"
                  className="text-xs font-medium text-[#0F3D4C] hover:underline"
                >
                  Ver garantías →
                </Link>
              </div>
              <ul className="mt-2 space-y-1 text-xs text-emerald-950">
                {linkedWorksRows.map((row, idx) => {
                  const work = Array.isArray(row.marking_works)
                    ? row.marking_works[0]
                    : row.marking_works;
                  if (!work) return null;
                  return (
                    <li key={work.id ?? idx}>
                      <strong>
                        {MARKING_TYPE_LABELS[work.marking_type] ??
                          work.marking_type}
                      </strong>{" "}
                      ({work.material}) · km {Number(work.km_from).toFixed(3)} →{" "}
                      {Number(work.km_to).toFixed(3)} · Garantía hasta{" "}
                      {work.warranty_ends_at} · {work.responsible}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>

        <SurveyUploadWorkspace
          orgId={survey.org_id}
          surveyId={survey.id}
          initialDirection={
            (survey.direction === "descendente"
              ? "descendente"
              : "ascendente") as ChainageDirection
          }
          initialVideos={(videos ?? []) as ExistingVideoRow[]}
          initialRuns={(runs ?? []) as ExistingRunRow[]}
          initialJobs={(jobs ?? []) as ProcessingJobRow[]}
          initialEvents={(events ?? []) as ProcessingEventRow[]}
          initialCalibrations={initialCalibrations}
          initialDerivatives={initialDerivatives}
          initialGpsSource={survey.gps_source}
          initialExternalGpsPath={survey.external_gps_path}
          initialGpxText={initialGpxText}
          initialPrimaryVideoUrl={initialPrimaryVideoUrl}
          initialPrimaryVideoId={firstUploaded?.id ?? null}
          initialGpsTimeOffsetSeconds={Number(survey.gps_time_offset_seconds ?? 0)}
          initialQualityConfig={
            (survey.quality_config ?? {}) as SurveyQualityConfig
          }
        />
      </main>
    </div>
  );
}
