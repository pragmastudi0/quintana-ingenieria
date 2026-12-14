import Link from "next/link";
import { StatusChip } from "@/components/ui/StatusChip";
import type { SimpleStatus } from "@/lib/survey-status";

export interface HomeSurvey {
  id: string;
  label: string;
  date: string;
  km: string;
  status: SimpleStatus;
  pending: number;
}

const fmtDate = (d: string) => (d ? d.split("-").reverse().join("/") : "");

export function SurveyList({ surveys, label, showPending = false }: { surveys: HomeSurvey[]; label: string; showPending?: boolean }) {
  return (
    <ul aria-label={label} className="divide-y divide-line overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface">
      {surveys.map((s) => (
        <li key={s.id}>
          <Link href={`/relevamientos/${s.id}`} className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 hover:bg-surface-muted">
            <span className="min-w-0">
              <span className="block font-medium text-ink">{s.label}</span>
              <span className="block text-sm text-ink-muted">
                {fmtDate(s.date)}
                {s.km && <span className="num"> · {s.km}</span>}
                {s.status.tone === "danger" && s.status.hint ? ` · ${s.status.hint}` : ""}
              </span>
            </span>
            <span className="flex items-center gap-2">
              {showPending && s.pending > 0 && <span className="text-sm font-semibold text-warn">{s.pending} para revisar</span>}
              <StatusChip label={s.status.label} tone={s.status.tone} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
