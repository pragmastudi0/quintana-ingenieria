import { redirect } from "next/navigation";

/** Dirección vieja (§7.3): los resultados ahora son la pestaña Deterioros de la ficha. */
export default async function SurveyResultsRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/relevamientos/${id}?tab=deterioros`);
}
