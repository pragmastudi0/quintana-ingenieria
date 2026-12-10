import Link from "next/link";
import { redirect } from "next/navigation";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Revisión: deterioros para revisar por relevamiento (la bandeja global completa llega en la parte 5). */
export default async function RevisionPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { active } = await getActiveOrgForPage(supabase, user.id);
  const { data } = active
    ? await supabase
        .from("observations_with_status")
        .select("survey_id")
        .eq("org_id", active.org_id)
        .eq("validation_status", "detectado_por_ia")
    : { data: [] };
  const counts = new Map<string, number>();
  for (const r of (data ?? []) as Array<{ survey_id: string }>) counts.set(r.survey_id, (counts.get(r.survey_id) ?? 0) + 1);
  return (
    <div className="space-y-6">
      <PageHeader title="Revisión" subtitle={`${[...counts.values()].reduce((a, b) => a + b, 0)} deterioros para revisar`} />
      {counts.size === 0 ? (
        <EmptyState title="No hay deterioros para revisar" description="Cuando se procese un recorrido, sus deterioros aparecen acá." />
      ) : (
        <ul className="space-y-2">
          {[...counts.entries()].map(([id, n]) => (
            <li key={id}>
              <Link href={`/relevamientos/${id}?tab=deterioros`} className="flex min-h-11 items-center justify-between rounded-[var(--radius-md)] border border-line bg-surface px-4 py-3 text-sm hover:border-primary">
                <span>Relevamiento</span>
                <span className="font-semibold text-warn">{n} para revisar</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
