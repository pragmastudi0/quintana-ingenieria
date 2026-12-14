import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { type RouteMilestoneItem } from "@/components/RouteAxisMap";
import { RouteDetailClient } from "@/components/RouteDetailClient";
import { RouteTimelineWorkspace } from "@/components/RouteTimelineWorkspace";
import { Card, CardTitle } from "@/components/ui/Card";
import { LinkTabs } from "@/components/ui/LinkTabs";
import { PageHeader } from "@/components/ui/PageHeader";
import { formatChainageLabel } from "@/lib/domain";
import { crackLengthM } from "@/lib/measures";
import { loadMeasures, type MeasurableObservation } from "@/lib/measures-server";
import { type GeoJsonLineString } from "@/lib/route-import";
import { createClient } from "@/lib/supabase/server";
import type { RouteTimelinePayload } from "@/lib/timeline";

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

/** Ficha de una ruta: Evolución (línea de tiempo) y Eje y mojones. */
export default async function RutaDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ tab?: string; sentido?: string }>;
}) {
  const { id } = await params;
  const query = (await searchParams) ?? {};
  const tab = query.tab === "eje" ? "eje" : "evolucion";
  const direction = query.sentido === "descendente" ? "descendente" : "ascendente";

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: summaryRaw } = await supabase.rpc("get_route_geometry_summary", { p_route_id: id });
  if (!summaryRaw) notFound();
  const summary = summaryRaw as RouteGeometrySummary;

  const header = (
    <>
      <PageHeader back={{ href: "/rutas", label: "Rutas" }} title={`${summary.code} · ${summary.name}`} />
      <LinkTabs
        label="Secciones de la ruta"
        current={tab}
        items={[
          { value: "evolucion", label: "Evolución", href: `/rutas/${id}?tab=evolucion&sentido=${direction}` },
          { value: "eje", label: "Eje y mojones", href: `/rutas/${id}?tab=eje` },
        ]}
      />
    </>
  );

  if (tab === "evolucion") {
    const { data: rawPayload } = await supabase.rpc("get_route_timeline_data", {
      p_route_id: id,
      p_direction: direction,
      p_segment_length_m: 100,
    });
    const payload = rawPayload as RouteTimelinePayload | null;
    if (!payload?.route) notFound();

    // Largo estimado de fisuras validadas (m de fisura cada 100 m), solo con referencia confiable.
    const cracks = (payload.validated_observations ?? []).filter(
      (o) => o.frame_id && (o.effective_class_code === "fisura_longitudinal" || o.effective_class_code === "fisura_transversal"),
    );
    const crackMeasures = await loadMeasures(supabase, cracks as unknown as MeasurableObservation[]);
    const measuresById = Object.fromEntries(
      Object.entries(crackMeasures).map(([oid, m]) => [oid, { largo_m: crackLengthM(m) }]),
    );
    return (
      <div className="mx-auto max-w-6xl">
        {header}
        <RouteTimelineWorkspace routeId={id} payload={payload} measuresById={measuresById} />
      </div>
    );
  }

  const { data: surveys } = await supabase
    .from("surveys")
    .select("id, direction, survey_date, km_from, km_to, gps_source")
    .eq("route_id", id)
    .order("survey_date", { ascending: false });

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {header}
      <RouteDetailClient
        routeId={id}
        initialThresholdM={Number(summary.off_route_threshold_m ?? 30)}
        initialLengthKm={summary.length_km !== null ? Number(summary.length_km) : null}
        axisGeoJson={summary.axis_geojson}
        milestones={summary.milestones ?? []}
      />
      <Card>
        <CardTitle>Relevamientos en esta ruta ({surveys?.length ?? 0})</CardTitle>
        {!surveys || surveys.length === 0 ? (
          <p className="mt-3 text-sm text-ink-muted">Todavía no hay relevamientos en esta ruta.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {surveys.map((s) => (
              <li key={s.id}>
                <Link
                  href={`/relevamientos/${s.id}`}
                  className="flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-line bg-surface-muted px-4 py-3 text-sm hover:border-primary"
                >
                  <span className="font-medium text-ink">
                    {s.survey_date} · <span className="capitalize">{s.direction}</span>
                  </span>
                  <span className="num text-xs text-ink-muted">
                    {s.km_from !== null
                      ? `Progresiva (km) ${formatChainageLabel(Number(s.km_from), true).replace(/^km /, "")}`
                      : "Progresiva estimada sobre el eje"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
