import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { RouteTimelineWorkspace } from "@/components/RouteTimelineWorkspace";
import { PILOT_WARNING_BANNER } from "@/lib/domain";
import { createClient } from "@/lib/supabase/server";
import type { RouteTimelinePayload } from "@/lib/timeline";

export const dynamic = "force-dynamic";

export default async function RouteTimelinePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ sentido?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const direction =
    query.sentido === "descendente" ? "descendente" : "ascendente";

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: rawPayload } = await supabase.rpc("get_route_timeline_data", {
    p_route_id: id,
    p_direction: direction,
    p_segment_length_m: 100,
  });

  if (!rawPayload) {
    notFound();
  }

  const payload = rawPayload as RouteTimelinePayload;
  if (!payload.route) {
    notFound();
  }

  return (
    <div className="min-h-screen bg-[#F8F7F4]">
      <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-900">
        {PILOT_WARNING_BANNER}
      </div>

      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Línea de tiempo · {payload.route.code}
            </p>
            <h1 className="text-xl font-semibold text-[#162328]">
              {payload.route.name}
            </h1>
          </div>
          <div className="flex gap-2">
            <Link
              href={`/rutas/${id}`}
              className="rounded-lg border border-[#C9C4B8] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#F1EFE9]"
            >
              Eje y mojones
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

      <main className="mx-auto max-w-6xl px-6 py-8">
        <RouteTimelineWorkspace routeId={id} payload={payload} />
      </main>
    </div>
  );
}
