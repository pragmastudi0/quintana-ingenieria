import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { IndicatorClassOption } from "@/components/ObservationEvidenceCard";
import type { ExistingRunRow } from "@/components/ProcessingRunsPanel";
import { SurveyResultsWorkspace } from "@/components/SurveyResultsWorkspace";
import type {
  ObservationMapRow,
  ObservationValidationRow,
  TrackLineGeoJson,
} from "@/lib/export";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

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
    .select("id, org_id, direction, survey_date, routes(code, name)")
    .eq("id", id)
    .maybeSingle();

  if (!survey) {
    notFound();
  }

  const [
    { data: runs },
    { data: obs },
    { data: classes },
    { data: trackGeoJson },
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
  ]);

  const obsIds = (obs ?? []).map((o: { id: string }) => o.id);
  const { data: validations } =
    obsIds.length > 0
      ? await supabase
          .from("observation_validations")
          .select("*")
          .in("observation_id", obsIds)
          .order("validated_at", { ascending: false })
      : { data: [] };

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
          surveyId={survey.id}
          routeLabel={routeLabel}
          runs={(runs ?? []) as ExistingRunRow[]}
          initialObservations={(obs ?? []) as ObservationMapRow[]}
          initialValidations={(validations ?? []) as ObservationValidationRow[]}
          indicatorClasses={(classes ?? []) as IndicatorClassOption[]}
          trackGeoJson={(trackGeoJson as TrackLineGeoJson | null) ?? null}
        />
      </main>
    </div>
  );
}
