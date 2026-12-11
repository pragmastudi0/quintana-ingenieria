import { redirect } from "next/navigation";
import type { IndicatorClassOption } from "@/components/ObservationEvidenceCard";
import { GlobalReview, type ReviewSurvey } from "@/components/review/GlobalReview";
import { PageHeader } from "@/components/ui/PageHeader";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import type { ObservationMapRow } from "@/lib/export";
import { normalizeTiers } from "@/lib/review";
import { canValidate } from "@/lib/roles";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Revisión: bandeja global con todos los deterioros sin revisar de la empresa (análisis
 * reales en revisión). Mismas funciones de validación que la ficha de cada relevamiento.
 */
export default async function RevisionPage({ searchParams }: { searchParams?: Promise<{ relevamiento?: string }> }) {
  if (!isSupabaseConfigured()) redirect("/panel");
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { active } = await getActiveOrgForPage(supabase, user.id);
  if (!active || !canValidate(active.role)) redirect("/panel");
  const initialSurveyId = (await searchParams)?.relevamiento ?? null;

  const { data: runRows } = await supabase
    .from("processing_runs")
    .select("id, survey_id, video_id, created_at, surveys(id, survey_date, direction, route_id, routes(code, name))")
    .eq("org_id", active.org_id)
    .eq("status", "revision_pendiente")
    .eq("is_simulated", false)
    .order("created_at", { ascending: false });

  type RunRow = {
    id: string;
    survey_id: string;
    video_id: string | null;
    surveys:
      | { id: string; survey_date: string; direction: string; route_id: string; routes: { code: string; name: string } | { code: string; name: string }[] | null }
      | null;
  };
  const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));
  const runs = (runRows ?? []) as unknown as RunRow[];
  const surveys: ReviewSurvey[] = [];
  for (const r of runs) {
    const s = one(r.surveys);
    if (!s || surveys.some((x) => x.id === s.id)) continue;
    const route = one(s.routes);
    surveys.push({
      id: s.id,
      runId: r.id,
      routeId: s.route_id,
      routeLabel: route ? `${route.code} · ${route.name}` : "Ruta",
      date: s.survey_date,
      direction: s.direction,
    });
  }
  const runIds = runs.map((r) => r.id);

  const [{ data: obs }, { data: classes }, { data: tiersRaw }, { data: videos }] = await Promise.all([
    runIds.length > 0
      ? supabase.from("observations_map_view").select("*").in("run_id", runIds).eq("validation_status", "detectado_por_ia")
      : Promise.resolve({ data: [] }),
    supabase.from("indicator_classes").select("code, label_es").eq("is_active", true).order("code", { ascending: true }),
    supabase.rpc("get_confidence_tiers", { p_org_id: active.org_id }),
    surveys.length > 0
      ? supabase
          .from("survey_videos")
          .select("id, storage_path")
          .in(
            "survey_id",
            surveys.map((s) => s.id),
          )
          .eq("upload_status", "uploaded")
      : Promise.resolve({ data: [] }),
  ]);

  // Mini-video de 2 s de la revisión rápida: el original de cada capítulo.
  const videoUrls: Record<string, string> = {};
  const videoRows = (videos ?? []) as Array<{ id: string; storage_path: string }>;
  if (videoRows.length > 0) {
    const { data: signed } = await supabase.storage.from("survey-videos").createSignedUrls(
      videoRows.map((v) => v.storage_path),
      3600,
    );
    for (const v of videoRows) {
      const hit = (signed ?? []).find((x) => x.path === v.storage_path);
      if (hit?.signedUrl) videoUrls[v.id] = hit.signedUrl;
    }
  }

  const items = (obs ?? []) as ObservationMapRow[];
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Revisión"
        subtitle={
          items.length === 0
            ? "Deterioros detectados que esperan tu revisión."
            : `${items.length} ${items.length === 1 ? "deterioro" : "deterioros"} esperan revisión en ${surveys.length} ${surveys.length === 1 ? "relevamiento" : "relevamientos"}.`
        }
      />
      <GlobalReview
        initialItems={items}
        surveys={surveys}
        classes={(classes ?? []) as IndicatorClassOption[]}
        tiers={normalizeTiers(tiersRaw)}
        videoUrls={videoUrls}
        initialSurveyId={initialSurveyId}
      />
    </div>
  );
}
