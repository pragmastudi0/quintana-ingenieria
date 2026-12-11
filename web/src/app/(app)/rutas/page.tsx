import { PageHeader } from "@/components/ui/PageHeader";
import { redirect } from "next/navigation";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { createClient } from "@/lib/supabase/server";
import { RoutesCatalogClient, type RouteCatalogItem } from "@/components/RoutesCatalogClient";

export const dynamic = "force-dynamic";

export default async function RutasPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  // Auditoría B-10: organización activa elegida por el usuario.
  const { active } = await getActiveOrgForPage(supabase, user.id);
  const orgId = active?.org_id ?? "";

  const { data: rawRoutes } = await supabase
    .from("routes")
    .select("id, code, name, axis_geom, off_route_threshold_m")
    .eq("org_id", orgId)
    .order("code", { ascending: true });

  const { data: milestones } = await supabase
    .from("route_milestones")
    .select("route_id");

  const { data: surveys } = await supabase
    .from("surveys")
    .select("route_id");

  const milestoneCounts = new Map<string, number>();
  for (const m of milestones ?? []) {
    milestoneCounts.set(m.route_id, (milestoneCounts.get(m.route_id) ?? 0) + 1);
  }
  const surveyCounts = new Map<string, number>();
  for (const s of surveys ?? []) {
    surveyCounts.set(s.route_id, (surveyCounts.get(s.route_id) ?? 0) + 1);
  }

  const items: RouteCatalogItem[] = (rawRoutes ?? []).map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    has_axis: r.axis_geom !== null,
    off_route_threshold_m: Number(r.off_route_threshold_m ?? 30),
    milestones_count: milestoneCounts.get(r.id) ?? 0,
    surveys_count: surveyCounts.get(r.id) ?? 0,
  }));

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Rutas" subtitle="Ejes, mojones y evolución de cada ruta." />
        {orgId ? (
          <RoutesCatalogClient orgId={orgId} routes={items} />
        ) : (
          <div className="rounded-[var(--radius-md)] border border-warn/30 bg-warn-soft p-4 text-sm text-warn">
            Tu usuario no tiene permisos internos de organización para administrar rutas.
          </div>
        )}
    </div>
  );
}
