"use client";

import { PHOTO_SLOTS_PER_LEVEL, SEVERITY_LEVELS, guideFor } from "@/lib/severity";

/** Guía visual desplegable por clase: criterios escritos y fotos de ejemplo por nivel. */
export function SeverityGuide({ classCode }: { classCode: string }) {
  const g = guideFor(classCode);
  if (!g) return null;
  return (
    <details className="rounded-[var(--radius-md)] border border-line bg-surface-muted p-2 text-xs">
      <summary className="cursor-pointer select-none font-medium text-primary">
        Guía de severidad: {g.nombre} ({g.rdd})
      </summary>
      <div className="mt-2 space-y-3">
        {SEVERITY_LEVELS.map((lvl) => {
          const nivel = g.niveles[lvl.value];
          const slots = Array.from({ length: Math.max(PHOTO_SLOTS_PER_LEVEL, nivel.fotos.length) }, (_, i) => nivel.fotos[i] ?? null);
          return (
            <div key={lvl.value}>
              <p className="font-semibold text-ink">{lvl.label}</p>
              <p className="text-ink">{nivel.criterio}</p>
              <div className="mt-1 grid grid-cols-3 gap-1.5">
                {slots.map((src, i) => (
                  <div
                    key={i}
                    data-testid="severity-photo-slot"
                    className="flex aspect-video items-center justify-center overflow-hidden rounded border border-dashed border-line-strong bg-surface text-center text-[10px] text-ink-muted"
                  >
                    {src ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={src} alt={`${g.nombre}, severidad ${lvl.label.toLowerCase()}, ejemplo ${i + 1}`} className="h-full w-full object-cover" />
                    ) : (
                      "Foto de ejemplo pendiente"
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
        <p className="text-[10px] text-ink-muted">
          Criterios editables en config/severity-guide.json, para ajustarlos al catálogo del comitente.
        </p>
      </div>
    </details>
  );
}
