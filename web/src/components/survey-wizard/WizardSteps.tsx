import { buttonClass } from "@/components/ui/Button";

export const WIZARD_STEPS = ["Recorrido", "Archivos", "Mojones", "Procesar"] as const;

export type WizardStep = 1 | 2 | 3 | 4;

/** Pasos del asistente: lista completa en pantallas anchas y «Paso N de 4» con barra en el celular. */
export function WizardSteps({ current }: { current: WizardStep }) {
  return (
    <div>
      <div className="sm:hidden" aria-hidden="true">
        <p className="text-sm font-semibold text-ink">
          Paso {current} de 4 · {WIZARD_STEPS[current - 1]}
        </p>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
          <div className="h-full rounded-full bg-primary" style={{ width: `${(current / 4) * 100}%` }} />
        </div>
      </div>
      <ol aria-label="Pasos del relevamiento" className="sr-only flex-wrap items-center gap-2 text-sm sm:not-sr-only sm:flex">
        {WIZARD_STEPS.map((label, idx) => {
          const n = (idx + 1) as WizardStep;
          const state = n === current ? "current" : n < current ? "done" : "todo";
          return (
            <li key={label} aria-current={state === "current" ? "step" : undefined} className="flex items-center gap-2">
              {idx > 0 && <span aria-hidden="true" className="h-px w-6 bg-line-strong" />}
              <span
                className={`flex items-center gap-2 rounded-full px-3 py-1.5 font-medium ${
                  state === "current" ? "bg-primary text-on-primary" : state === "done" ? "bg-ok-soft text-ok" : "bg-surface-muted text-ink-muted"
                }`}
              >
                <span aria-hidden="true">{state === "done" ? "✓" : n}</span>
                {label}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function WizardNav({
  onBack,
  onNext,
  nextLabel = "Siguiente",
  nextDisabled = false,
  busy = false,
  nextType = "button",
}: {
  onBack?: () => void;
  onNext?: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
  busy?: boolean;
  nextType?: "button" | "submit";
}) {
  return (
    <div className="sticky bottom-16 z-10 -mx-5 -mb-5 flex items-center justify-between gap-3 border-t border-line bg-surface px-5 py-3 sm:-mx-6 sm:-mb-6 sm:px-6 md:static md:mx-0 md:mb-0 md:bg-transparent md:px-0 md:pb-0">
      {onBack ? (
        <button type="button" onClick={onBack} className={buttonClass("secondary")}>
          Atrás
        </button>
      ) : (
        <span />
      )}
      <button
        type={nextType}
        onClick={nextType === "button" ? onNext : undefined}
        disabled={nextDisabled || busy}
        className={buttonClass("primary", "md", "px-6")}
      >
        {nextLabel}
      </button>
    </div>
  );
}
