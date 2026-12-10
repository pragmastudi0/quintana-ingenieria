import Link from "next/link";
import { redirect } from "next/navigation";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { createClient } from "@/lib/supabase/server";
import { RoutesCatalogClient, type RouteCatalogItem } from "@/components/RoutesCatalogClient";
import { PILOT_WARNING_BANNER } from "@/lib/domain";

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
    <div className="min-h-screen bg-[#F8F7F4]">
      <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-900">
        {PILOT_WARNING_BANNER}
      </div>

      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Catálogo vial y referencia lineal
            </p>
            <h1 className="text-xl font-semibold text-[#162328]">
              Rutas, ejes y mojones
            </h1>
          </div>
          <Link
            href="/panel"
            className="rounded-lg border border-[#C9C4B8] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#F1EFE9]"
          >
            ← Volver al panel
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        {orgId ? (
          <RoutesCatalogClient orgId={orgId} routes={items} />
        ) : (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
            Tu usuario no tiene permisos internos de organización para administrar rutas.
          </div>
        )}
      </main>
    </div>
  );
}
