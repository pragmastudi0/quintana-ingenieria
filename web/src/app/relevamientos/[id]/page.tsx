import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  SurveyUploadWorkspace,
  type ExistingVideoRow,
  type SurveyQualityConfig,
} from "@/components/SurveyUploadWorkspace";
import type {
  ExistingRunRow,
  ProcessingEventRow,
  ProcessingJobRow,
} from "@/components/ProcessingRunsPanel";
import { formatChainageLabel } from "@/lib/domain";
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
        </section>

        <SurveyUploadWorkspace
          orgId={survey.org_id}
          surveyId={survey.id}
          initialVideos={(videos ?? []) as ExistingVideoRow[]}
          initialRuns={(runs ?? []) as ExistingRunRow[]}
          initialJobs={(jobs ?? []) as ProcessingJobRow[]}
          initialEvents={(events ?? []) as ProcessingEventRow[]}
          initialGpsSource={survey.gps_source}
          initialExternalGpsPath={survey.external_gps_path}
          initialGpsTimeOffsetSeconds={Number(survey.gps_time_offset_seconds ?? 0)}
          initialQualityConfig={
            (survey.quality_config ?? {}) as SurveyQualityConfig
          }
        />
      </main>
    </div>
  );
}
