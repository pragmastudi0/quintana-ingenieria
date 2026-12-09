import Link from "next/link";
import { redirect } from "next/navigation";
import { PILOT_WARNING_BANNER, formatChainageLabel } from "@/lib/domain";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface SurveyRow {
  id: string;
  km_from: number | null;
  km_to: number | null;
  direction: string;
  survey_date: string;
  camera_model: string | null;
  gps_source: string;
  routes: { code: string; name: string } | { code: string; name: string }[] | null;
  survey_videos: { id: string; upload_status: string }[] | null;
  processing_runs: { id: string; status: string }[] | null;
}

export default async function SurveysListPage() {
  if (!isSupabaseConfigured()) {
    redirect("/panel");
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: surveys } = await supabase
    .from("surveys")
    .select(
      "id, km_from, km_to, direction, survey_date, camera_model, gps_source, routes(code, name), survey_videos(id, upload_status), processing_runs(id, status)",
    )
    .order("created_at", { ascending: false });

  const rows = (surveys ?? []) as SurveyRow[];

  return (
    <div className="min-h-screen bg-[#F8F7F4]">
      <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-900">
        {PILOT_WARNING_BANNER}
      </div>

      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div>
            <Link
              href="/panel"
              className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C] hover:underline"
            >
              ← Volver al panel
            </Link>
            <h1 className="mt-1 text-xl font-semibold text-[#162328]">
              Relevamientos
            </h1>
          </div>

          <Link
            href="/relevamientos/nuevo"
            className="rounded-lg bg-[#0F3D4C] px-4 py-2 text-sm font-medium text-white transition hover:bg-[#0B2E39]"
          >
            + Nuevo relevamiento
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        {rows.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#C9C4B8] bg-white p-10 text-center">
            <h2 className="text-base font-semibold text-[#162328]">
              Todavía no hay relevamientos cargados
            </h2>
            <p className="mt-1 text-sm text-[#526066]">
              Creá el primer relevamiento para subir videos de prueba con carga
              reanudable TUS.
            </p>
            <Link
              href="/relevamientos/nuevo"
              className="mt-4 inline-block rounded-lg bg-[#0F3D4C] px-4 py-2 text-sm font-medium text-white"
            >
              Crear primer relevamiento
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            {rows.map((survey) => {
              const route = Array.isArray(survey.routes)
                ? survey.routes[0]
                : survey.routes;
              const videos = survey.survey_videos ?? [];
              const uploadedCount = videos.filter(
                (v) => v.upload_status === "uploaded",
              ).length;
              const latestRun = survey.processing_runs?.[0] ?? null;

              return (
                <Link
                  key={survey.id}
                  href={`/relevamientos/${survey.id}`}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#DFDBD2] bg-white p-5 transition hover:border-[#0F3D4C]"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#162328]">
                        {route ? `${route.code} · ${route.name}` : "Ruta"}
                      </span>
                      <span className="rounded-full bg-[#EFECE4] px-2.5 py-0.5 text-xs capitalize text-[#39464B]">
                        {survey.direction}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#526066]">
                      Fecha: {survey.survey_date} ·{" "}
                      {survey.km_from !== null || survey.km_to !== null
                        ? `${formatChainageLabel(survey.km_from, true)} → ${formatChainageLabel(survey.km_to, true)}`
                        : "Sin rango kilométrico"}{" "}
                      · GPS: {survey.gps_source.toUpperCase()}
                    </p>
                  </div>

                  <div className="flex items-center gap-3 text-xs">
                    <span className="rounded-md bg-[#FAF9F6] px-2.5 py-1 font-medium text-[#39464B]">
                      {uploadedCount}/{videos.length} videos subidos
                    </span>
                    <span className="rounded-full bg-[#0F3D4C]/10 px-2.5 py-1 font-semibold text-[#0F3D4C]">
                      {latestRun ? latestRun.status : "Sin procesar"}
                    </span>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
