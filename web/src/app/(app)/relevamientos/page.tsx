import { redirect } from "next/navigation";
import { SurveyList, type HomeSurvey } from "@/components/home/SurveyList";
import { ButtonLink } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { formatChainageLabel } from "@/lib/domain";
import { canOperate, canValidate } from "@/lib/roles";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";
import { simpleSurveyStatus } from "@/lib/survey-status";

export const dynamic = "force-dynamic";

interface SurveyRow {
  id: string;
  km_from: number | null;
  km_to: number | null;
  survey_date: string;
  routes: { code: string; name: string } | { code: string; name: string }[] | null;
  survey_videos: { upload_status: string }[] | null;
  processing_runs: { status: string; created_at: string }[] | null;
}

/** Relevamientos de la empresa, del más nuevo al más viejo, con su estado en palabras simples. */
export default async function SurveysListPage() {
  if (!isSupabaseConfigured()) redirect("/panel");
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { active } = await getActiveOrgForPage(supabase, user.id);
  if (!active) redirect("/panel");

  const role = active.role;
  // Ingeniero y lectura: «Progresiva (km)»; el operador ve «km» (glosario, §7).
  const kmPrefix = role === "operator" ? "km" : "Progresiva (km)";

  const { data } = await supabase
    .from("surveys")
    .select("id, km_from, km_to, survey_date, routes(code, name), survey_videos(upload_status), processing_runs(status, created_at)")
    .eq("org_id", active.org_id)
    .order("survey_date", { ascending: false })
    .order("created_at", { ascending: false });

  const pendingBySurvey = new Map<string, number>();
  if (canValidate(role)) {
    const { data: pend } = await supabase
      .from("observations_with_status")
      .select("survey_id")
      .eq("org_id", active.org_id)
      .eq("validation_status", "detectado_por_ia");
    for (const r of (pend ?? []) as Array<{ survey_id: string }>) {
      pendingBySurvey.set(r.survey_id, (pendingBySurvey.get(r.survey_id) ?? 0) + 1);
    }
  }

  const one = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);
  const rows: HomeSurvey[] = ((data ?? []) as SurveyRow[]).map((s) => {
    const route = one(s.routes);
    const km = (v: number | null) => formatChainageLabel(v, false).replace(/^km /, "");
    return {
      id: s.id,
      label: route ? `${route.code} · ${route.name}` : "Relevamiento",
      date: s.survey_date,
      km: s.km_from !== null && s.km_to !== null ? `${kmPrefix} ${km(s.km_from)} → ${km(s.km_to)}` : "",
      status: simpleSurveyStatus({ videos: s.survey_videos ?? [], runs: s.processing_runs ?? [] }),
      pending: pendingBySurvey.get(s.id) ?? 0,
    };
  });

  const canCreate = canOperate(role);
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Relevamientos"
        subtitle={rows.length > 0 ? `${rows.length} ${rows.length === 1 ? "recorrido cargado" : "recorridos cargados"}` : undefined}
        actions={canCreate ? <ButtonLink href="/relevamientos/nuevo">Nuevo relevamiento</ButtonLink> : undefined}
      />
      {rows.length === 0 ? (
        <EmptyState
          title="Todavía no hay relevamientos"
          description="Elegís la ruta, subís el video y el GPX del recorrido, y el sistema marca los deterioros."
          actionHref={canCreate ? "/relevamientos/nuevo" : undefined}
          actionLabel={canCreate ? "Cargar el primer recorrido" : undefined}
        />
      ) : (
        <SurveyList surveys={rows} label="Relevamientos" showPending />
      )}
    </div>
  );
}
