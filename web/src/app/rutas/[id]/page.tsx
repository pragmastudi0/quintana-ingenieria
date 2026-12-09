import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { RouteDetailClient } from "@/components/RouteDetailClient";
import { type RouteMilestoneItem } from "@/components/RouteAxisMap";
import { type GeoJsonLineString } from "@/lib/route-import";
import { PILOT_WARNING_BANNER, formatChainageLabel } from "@/lib/domain";

export const dynamic = "force-dynamic";

interface RouteGeometrySummary {
  route_id: string;
  code: string;
  name: string;
  off_route_threshold_m: number;
  axis_geojson: GeoJsonLineString | null;
  length_km: number | null;
  milestones: RouteMilestoneItem[];
}

export default async function RutaDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: summaryRaw } = await supabase.rpc("get_route_geometry_summary", {
    p_route_id: id,
  });

  if (!summaryRaw) {
    notFound();
  }

  const summary = summaryRaw as RouteGeometrySummary;

  const { data: surveys } = await supabase
    .from("surveys")
    .select("id, direction, survey_date, km_from, km_to, gps_source")
    .eq("route_id", id)
    .order("survey_date", { ascending: false });

  return (
    <div className="min-h-screen bg-[#F8F7F4]">
      <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-900">
        {PILOT_WARNING_BANNER}
      </div>

      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Ruta {summary.code}
            </p>
            <h1 className="text-xl font-semibold text-[#162328]">
              {summary.name}
            </h1>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href={`/rutas/${id}/linea-tiempo`}
              className="rounded-lg bg-[#0F3D4C] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B2E39]"
            >
              Ver línea de tiempo
            </Link>
            <Link
              href="/rutas"
              className="rounded-lg border border-[#C9C4B8] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#F1EFE9]"
            >
              ← Catálogo de rutas
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-6 py-8">
        <RouteDetailClient
          routeId={id}
          initialThresholdM={Number(summary.off_route_threshold_m ?? 30)}
          initialLengthKm={
            summary.length_km !== null ? Number(summary.length_km) : null
          }
          axisGeoJson={summary.axis_geojson}
          milestones={summary.milestones ?? []}
        />

        <section className="rounded-2xl border border-[#DFDBD2] bg-white p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-[#162328]">
              Relevamientos en esta ruta ({surveys?.length ?? 0})
            </h2>
            <Link
              href="/relevamientos/nuevo"
              className="text-xs font-medium text-[#0F3D4C] hover:underline"
            >
              + Nuevo relevamiento
            </Link>
          </div>

          {!surveys || surveys.length === 0 ? (
            <p className="mt-3 text-sm text-[#526066]">
              Sin relevamientos asociados todavía.
            </p>
          ) : (
            <div className="mt-3 space-y-2">
              {surveys.map((s) => (
                <Link
                  key={s.id}
                  href={`/relevamientos/${s.id}`}
                  className="flex items-center justify-between rounded-xl border border-[#E6E2D9] bg-[#FAF9F6] px-4 py-3 text-sm hover:border-[#0F3D4C]"
                >
                  <span className="font-medium text-[#162328]">
                    {s.survey_date} · Sentido {s.direction}
                  </span>
                  <span className="text-xs text-[#526066]">
                    {s.km_from !== null
                      ? formatChainageLabel(Number(s.km_from), true)
                      : "Progresiva estimada por eje"}{" "}
                    · GPS: {s.gps_source}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
