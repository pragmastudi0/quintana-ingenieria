import Link from "next/link";
import { ButtonLink } from "@/components/ui/Button";
import { StatusChip } from "@/components/ui/StatusChip";
import { SurveyList, type HomeSurvey } from "./SurveyList";

export interface ExpiringWarranty {
  id: string;
  label: string;
  daysRemaining: number;
}
export interface CriticalSegment {
  routeId: string;
  routeLabel: string;
  direction: string;
  kmStart: number;
  kmEnd: number;
  paintDeltaPct: number | null;
  pavementCount: number;
}
export interface DraftSummary {
  id: string;
  title: string;
  updated: string;
}

const km = (v: number) => v.toFixed(3).replace(".", ",");

function Metric({ value, label, href, cta, tone }: { value: number; label: string; href: string; cta: string; tone: "warn" | "neutral" }) {
  return (
    <div className="flex flex-col justify-between gap-3 rounded-[var(--radius-lg)] border border-line bg-surface p-5 shadow-sm">
      <div>
        <p className={`text-3xl font-semibold tabular-nums ${tone === "warn" && value > 0 ? "text-warn" : "text-ink"}`}>{value}</p>
        <p className="text-sm text-ink-muted">{label}</p>
      </div>
      <Link href={href} className="text-sm font-semibold text-primary hover:underline">
        {cta} →
      </Link>
    </div>
  );
}

export function EngineerHome({
  name,
  pendingCount,
  canReview,
  expiringWarranties,
  criticalSegments,
  surveys,
  drafts,
}: {
  name: string;
  pendingCount: number;
  canReview: boolean;
  expiringWarranties: ExpiringWarranty[];
  criticalSegments: CriticalSegment[];
  surveys: HomeSurvey[];
  drafts: DraftSummary[];
}) {
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold tracking-tight text-ink">Hola{name ? `, ${name}` : ""}</h1>

      <section aria-label="Resumen" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {canReview &&
          (pendingCount > 0 ? (
            <div className="flex flex-col justify-between gap-3 rounded-[var(--radius-lg)] border border-warn/30 bg-warn-soft p-5">
              <div>
                <p className="text-3xl font-semibold text-warn tabular-nums">{pendingCount}</p>
                <p className="text-sm text-ink">deterioros para revisar</p>
              </div>
              <ButtonLink href="/revision">Revisar</ButtonLink>
            </div>
          ) : (
            <div className="rounded-[var(--radius-lg)] border border-ok/30 bg-ok-soft p-5">
              <p className="text-lg font-semibold text-ok">Estás al día</p>
              <p className="text-sm text-ink">No hay deterioros para revisar.</p>
            </div>
          ))}
        <Metric value={expiringWarranties.length} label="garantías por vencer en 60 días" href="/demarcacion" cta="Ver obras" tone="warn" />
        <Metric value={criticalSegments.length} label="tramos donde empeoraron pavimento y pintura" href="#tramos" cta="Ver tramos" tone="warn" />
      </section>

      {expiringWarranties.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-ink">Garantías por vencer</h2>
          <ul className="divide-y divide-line rounded-[var(--radius-lg)] border border-line bg-surface">
            {expiringWarranties.map((w) => (
              <li key={w.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span className="text-ink">{w.label}</span>
                <StatusChip label={`Vence en ${w.daysRemaining} días`} tone="warn" />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section id="tramos" className="space-y-3">
        <h2 className="text-base font-semibold text-ink">Tramos donde empeoraron pavimento y pintura</h2>
        {criticalSegments.length === 0 ? (
          <p className="text-sm text-ink-muted">Entre los dos últimos relevamientos de cada ruta no hay tramos que hayan empeorado juntos.</p>
        ) : (
          <ul className="divide-y divide-line rounded-[var(--radius-lg)] border border-line bg-surface">
            {criticalSegments.map((c) => (
              <li key={`${c.routeId}-${c.direction}-${c.kmStart}`}>
                <Link href={`/rutas/${c.routeId}?tab=evolucion&sentido=${c.direction}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm hover:bg-surface-muted">
                  <span className="text-ink">
                    {c.routeLabel} · <span className="num">Progresiva (km) {km(c.kmStart)} → {km(c.kmEnd)}</span>
                  </span>
                  <span className="text-ink-muted">
                    Pintura {c.paintDeltaPct !== null ? `${c.paintDeltaPct.toFixed(0)} %` : "—"} · {c.pavementCount} deterioros
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {drafts.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-ink">Informes en borrador</h2>
            <Link href="/informes" className="text-sm font-medium text-primary hover:underline">Ver todos →</Link>
          </div>
          <ul className="divide-y divide-line rounded-[var(--radius-lg)] border border-line bg-surface">
            {drafts.map((d) => (
              <li key={d.id}>
                <Link href={`/informes/${d.id}`} className="flex items-center justify-between px-4 py-3 text-sm hover:bg-surface-muted">
                  <span className="text-ink">{d.title}</span>
                  <StatusChip status="borrador" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-ink">Últimos relevamientos</h2>
          <Link href="/relevamientos" className="text-sm font-medium text-primary hover:underline">Ver todos →</Link>
        </div>
        {surveys.length === 0 ? (
          <p className="text-sm text-ink-muted">Todavía no hay relevamientos.</p>
        ) : (
          <SurveyList surveys={surveys} label="Últimos relevamientos" showPending={canReview} />
        )}
      </section>
    </div>
  );
}
