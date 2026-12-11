"use client";

import { useId } from "react";
import { SEVERITY_LEVELS, type SeverityLevel } from "@/lib/severity";

interface SeverityPickerProps {
  value: SeverityLevel | "";
  onChange: (v: SeverityLevel | "") => void;
  label?: string;
  compact?: boolean;
}

/** Severidad visual asignada por el ingeniero (opcional). */
export function SeverityPicker({ value, onChange, label = "Severidad visual (opcional)", compact = false }: SeverityPickerProps) {
  const name = useId();
  const options: Array<{ value: SeverityLevel | ""; label: string }> = [{ value: "", label: "Sin asignar" }, ...SEVERITY_LEVELS];
  return (
    <div role="radiogroup" aria-label={label} className="space-y-1">
      {!compact && <p className="text-xs font-medium text-ink-muted">{label}</p>}
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <label
            key={o.value || "none"}
            className={`cursor-pointer rounded-[var(--radius-md)] border px-2.5 py-1 text-xs font-medium ${
              value === o.value ? "border-primary bg-primary text-white" : "border-line-strong bg-surface text-ink"
            }`}
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            {o.label}
          </label>
        ))}
      </div>
    </div>
  );
}
