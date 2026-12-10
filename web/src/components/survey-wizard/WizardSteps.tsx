export const WIZARD_STEPS = ["Recorrido", "Archivos", "Mojones", "Procesar"] as const;

export type WizardStep = 1 | 2 | 3 | 4;

export function WizardSteps({ current }: { current: WizardStep }) {
  return (
    <ol aria-label="Pasos del relevamiento" className="flex flex-wrap gap-2 text-xs">
      {WIZARD_STEPS.map((label, idx) => {
        const n = (idx + 1) as WizardStep;
        const state = n === current ? "current" : n < current ? "done" : "todo";
        return (
          <li
            key={label}
            aria-current={state === "current" ? "step" : undefined}
            className={`flex items-center gap-2 rounded-full px-3 py-1.5 font-medium ${
              state === "current"
                ? "bg-[#0F3D4C] text-white"
                : state === "done"
                  ? "bg-emerald-100 text-emerald-900"
                  : "bg-[#EFECE4] text-[#526066]"
            }`}
          >
            <span aria-hidden="true">{state === "done" ? "✓" : n}</span>
            {label}
          </li>
        );
      })}
    </ol>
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
    <div className="flex items-center justify-between gap-3 border-t border-[#EAE6DC] pt-4">
      {onBack ? (
        <button
          type="button"
          onClick={onBack}
          className="rounded-lg border border-[#C9C4B8] bg-white px-4 py-2 text-sm font-medium text-[#162328] hover:bg-[#F1EFE9]"
        >
          Atrás
        </button>
      ) : (
        <span />
      )}
      <button
        type={nextType}
        onClick={nextType === "button" ? onNext : undefined}
        disabled={nextDisabled || busy}
        className="rounded-lg bg-[#0F3D4C] px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-[#0B2E39] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {nextLabel}
      </button>
    </div>
  );
}
