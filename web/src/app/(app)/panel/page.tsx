import { redirect } from "next/navigation";
import { EngineerHome, type DraftSummary, type ExpiringWarranty } from "@/components/home/EngineerHome";
import { OperatorHome } from "@/components/home/OperatorHome";
import type { HomeSurvey } from "@/components/home/SurveyList";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { formatChainageLabel } from "@/lib/domain";
import { criticalSegmentsFrom } from "@/lib/home-data";
import { canValidate } from "@/lib/roles";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";
import { simpleSurveyStatus } from "@/lib/survey-status";
import type { RouteTimelinePayload } from "@/lib/timeline";
import { MARKING_TYPE_LABELS } from "@/lib/warranties";

export const dynamic = "force-dynamic";

interface SurveyRow {
  id: string;
  survey_date: string;
  km_from: number | null;
  km_to: number | null;
  direction: string;
  route_id: string;
  routes: { code: string; name: string } | { code: string; name: string }[] | null;
  survey_videos: { upload_status: string }[] | null;
  processing_runs: { status: string; created_at: string }[] | null;
}

const one = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);

/** Inicio (reemplaza el panel): contenido según el rol. */
export default async function InicioPage() {
  if (!isSupabaseConfigured()) {
    return (
      <div className="rounded-[var(--radius-lg)] border border-warn/30 bg-warn-soft p-6 text-warn">
        <h1 className="text-lg font-semibold">Configuración pendiente</h1>
        <p className="mt-2 text-sm">Falta conectar la base de datos de la plataforma.</p>
      </div>
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { active } = await getActiveOrgForPage(supabase, user.id);
  const role = active?.role ?? null;
  if (role === "client_reader") redirect("/informes");
  if (!active) {
    return (
      <div className="rounded-[var(--radius-lg)] border border-warn/30 bg-warn-soft p-6 text-warn">
        <h1 className="text-lg font-semibold">Tu usuario todavía no tiene empresa asignada</h1>
        <p className="mt-2 text-sm">Pedile al administrador que te agregue.</p>
      </div>
    );
  }
  const orgId = active.org_id;
  const name = (user.email ?? "").split("@")[0];
  const isOperator = role === "operator";
  const reviewer = canValidate(role);

  let surveyQuery = supabase
    .from("surveys")
    .select("id, survey_date, km_from, km_to, direction, route_id, routes(code, name), survey_videos(upload_status), processing_runs(status, created_at)")
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(6);
  if (isOperator) surveyQuery = surveyQuery.eq("created_by", user.id);
  const { data: surveyRows } = await surveyQuery;

  const pendingBySurvey = new Map<string, number>();
  let pendingCount = 0;
  if (reviewer) {
    const { data: pend } = await supabase
      .from("observations_with_status")
      .select("survey_id")
      .eq("org_id", orgId)
      .eq("validation_status", "detectado_por_ia");
    for (const r of (pend ?? []) as Array<{ survey_id: string }>) {
      pendingBySurvey.set(r.survey_id, (pendingBySurvey.get(r.survey_id) ?? 0) + 1);
      pendingCount += 1;
    }
  }

  const surveys: HomeSurvey[] = ((surveyRows ?? []) as SurveyRow[]).map((s) => {
    const route = one(s.routes);
    return {
      id: s.id,
      label: route ? `${route.code} · ${route.name}` : "Relevamiento",
      date: s.survey_date,
      km:
        s.km_from !== null && s.km_to !== null
          ? `km ${formatChainageLabel(s.km_from, false).replace("km ", "")} → ${formatChainageLabel(s.km_to, false).replace("km ", "")}`
          : "",
      status: simpleSurveyStatus({ videos: s.survey_videos ?? [], runs: s.processing_runs ?? [] }),
      pending: pendingBySurvey.get(s.id) ?? 0,
    };
  });

  if (isOperator) return <OperatorHome name={name} surveys={surveys} />;

  // Garantías que vencen en los próximos 60 días.
  const { data: works } = await supabase
    .from("marking_works_status_view")
    .select("id, route_code, km_from, km_to, marking_type, days_remaining")
    .eq("org_id", orgId)
    .gte("days_remaining", 0)
    .lte("days_remaining", 60)
    .order("days_remaining");
  const expiringWarranties: ExpiringWarranty[] = (
    (works ?? []) as Array<{ id: string; route_code: string; km_from: number; km_to: number; marking_type: string; days_remaining: number }>
  ).map((w) => ({
    id: w.id,
    label: `${w.route_code} km ${Number(w.km_from).toFixed(1).replace(".", ",")}–${Number(w.km_to).toFixed(1).replace(".", ",")} · ${MARKING_TYPE_LABELS[w.marking_type] ?? w.marking_type}`,
    daysRemaining: w.days_remaining,
  }));

  // Tramos donde empeoraron juntos pavimento y pintura (dos últimos relevamientos por ruta y sentido).
  const { data: routes } = await supabase.from("routes").select("id, code").eq("org_id", orgId).order("code").limit(10);
  const criticalSegments = (
    await Promise.all(
      ((routes ?? []) as Array<{ id: string; code: string }>).flatMap((r) =>
        (["ascendente", "descendente"] as const).map(async (dir) => {
          const { data } = await supabase.rpc("get_route_timeline_data", { p_route_id: r.id, p_direction: dir, p_segment_length_m: 100 });
          return data ? criticalSegmentsFrom(data as RouteTimelinePayload, r.code) : [];
        }),
      ),
    )
  ).flat();

  const { data: draftRows } = await supabase
    .from("reports")
    .select("id, title, updated_at")
    .eq("org_id", orgId)
    .eq("status", "borrador")
    .order("updated_at", { ascending: false })
    .limit(5);
  const drafts: DraftSummary[] = ((draftRows ?? []) as Array<{ id: string; title: string; updated_at: string }>).map((d) => ({
    id: d.id,
    title: d.title,
    updated: d.updated_at,
  }));

  return (
    <EngineerHome
      name={name}
      pendingCount={pendingCount}
      canReview={reviewer}
      expiringWarranties={expiringWarranties}
      criticalSegments={criticalSegments}
      surveys={surveys}
      drafts={drafts}
    />
  );
}
