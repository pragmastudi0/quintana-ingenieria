import { redirect } from "next/navigation";

/** Dirección vieja (§7.3): la línea de tiempo ahora es la pestaña Evolución de la ruta. */
export default async function RouteTimelineRedirect({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ sentido?: string }>;
}) {
  const { id } = await params;
  const { sentido } = await searchParams;
  const dir = sentido === "descendente" ? "descendente" : "ascendente";
  redirect(`/rutas/${id}?tab=evolucion&sentido=${dir}`);
}
