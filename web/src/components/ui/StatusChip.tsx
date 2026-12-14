/**
 * Chip de estado con un único significado por color (docs/UX_REDISENO.md §6):
 * verde = terminado/confirmado, ámbar = pendiente/en proceso, rojo = con problema/descartado,
 * gris = neutro (borrador, sin datos). Siempre lleva texto.
 */
export type StatusTone = "ok" | "warn" | "danger" | "neutral";

export const STATUS_PRESETS: Record<string, { label: string; tone: StatusTone }> = {
  terminado: { label: "Terminado", tone: "ok" },
  confirmado: { label: "Confirmado", tone: "ok" },
  corregido: { label: "Corregido", tone: "ok" },
  emitido: { label: "Emitido", tone: "ok" },
  pendiente: { label: "Para revisar", tone: "warn" },
  listo_para_revisar: { label: "Listo para revisar", tone: "warn" },
  en_proceso: { label: "En proceso", tone: "warn" },
  subiendo: { label: "Subiendo", tone: "warn" },
  procesando: { label: "Procesando", tone: "warn" },
  con_problemas: { label: "Con problemas", tone: "danger" },
  descartado: { label: "Descartado", tone: "danger" },
  borrador: { label: "Borrador", tone: "neutral" },
  no_revisado: { label: "No revisado", tone: "neutral" },
};

const TONE_CLASS: Record<StatusTone, string> = {
  ok: "bg-ok-soft text-ok border-ok/30",
  warn: "bg-warn-soft text-warn border-warn/30",
  danger: "bg-danger-soft text-danger border-danger/30",
  neutral: "bg-surface-muted text-ink-muted border-line",
};

export function StatusChip({ status, label, tone }: { status?: string; label?: string; tone?: StatusTone }) {
  const preset = status ? STATUS_PRESETS[status] : undefined;
  const t = tone ?? preset?.tone ?? "neutral";
  const text = label ?? preset?.label ?? status ?? "";
  return (
    <span
      data-testid="status-chip"
      data-tone={t}
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${TONE_CLASS[t]}`}
    >
      {text}
    </span>
  );
}
