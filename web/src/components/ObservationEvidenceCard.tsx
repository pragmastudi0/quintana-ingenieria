"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  PRODUCT_LIMITATIONS_TEXT,
  SIMULATED_RESULT_BANNER,
  formatChainageLabel,
} from "@/lib/domain";
import {
  VALIDATION_METHOD_LABELS,
  VALIDATION_STATUS_LABELS,
  type ObservationMapRow,
  type ObservationValidationRow,
} from "@/lib/export";
import { createClient } from "@/lib/supabase/client";
import { SeverityGuide } from "@/components/review/SeverityGuide";
import { SeverityPicker } from "@/components/review/SeverityPicker";
import type { SeverityLevel } from "@/lib/severity";
import type { MeasuresResult } from "@/lib/measures";

export interface IndicatorClassOption {
  code: string;
  label_es: string;
}

interface ObservationEvidenceCardProps {
  observation: ObservationMapRow | null;
  validations: ObservationValidationRow[];
  indicatorClasses: IndicatorClassOption[];
  onValidate: (payload: {
    observationId: string;
    decision: "confirmado" | "corregido" | "rechazado";
    validatedClassCode: string | null;
    validatedSeverity: string | null;
    technicalNote: string | null;
  }) => Promise<void>;
  /** Auditoría A-03: solo validator o admin validan (la base también lo exige). */
  canValidate?: boolean;
  /** Medidas estimadas de apoyo; null o ausente si no hay referencia confiable. */
  measures?: MeasuresResult | null;
}

export function ObservationEvidenceCard({
  observation,
  validations,
  indicatorClasses,
  onValidate,
  canValidate = true,
  measures = null,
}: ObservationEvidenceCardProps) {
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [decision, setDecision] = useState<"confirmado" | "corregido" | "rechazado">(
    "confirmado",
  );
  const [correctedClass, setCorrectedClass] = useState<string>("");
  const [severity, setSeverity] = useState<SeverityLevel | "">("");
  const [note, setNote] = useState<string>("");
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!observation) {
      setSignedUrl(null);
      return;
    }
    setDecision(
      observation.validation_status === "corregido" ||
        observation.validation_status === "rechazado"
        ? observation.validation_status
        : "confirmado",
    );
    setCorrectedClass(observation.effective_class_code);
    setSeverity((observation.effective_severity as SeverityLevel | null) ?? "");
    setNote(observation.technical_note ?? "");
    setErrorMsg(null);

    let cancelled = false;
    async function loadSignedUrl() {
      if (!observation) return;
      try {
        const supabase = createClient();
        const { data } = await supabase.storage
          .from("survey-frames")
          .createSignedUrl(observation.frame_storage_path, 300);
        if (!cancelled) {
          setSignedUrl(data?.signedUrl ?? null);
        }
      } catch {
        if (!cancelled) {
          setSignedUrl(null);
        }
      }
    }
    void loadSignedUrl();
    return () => {
      cancelled = true;
    };
  }, [observation]);

  if (!observation) {
    return (
      <div className="rounded-[var(--radius-lg)] border border-line bg-surface p-6 text-sm text-ink-muted">
        Seleccioná una observación del mapa o de la lista para ver el fotograma
        de evidencia y registrar su validación.
      </div>
    );
  }

  const frameW = observation.frame_width || 1920;
  const frameH = observation.frame_height || 1080;
  const bx = observation.bbox.x ?? observation.bbox.x1 ?? 0;
  const by = observation.bbox.y ?? observation.bbox.y1 ?? 0;
  const bw =
    observation.bbox.w ??
    Math.max(10, (observation.bbox.x2 ?? bx + 40) - bx);
  const bh =
    observation.bbox.h ??
    Math.max(10, (observation.bbox.y2 ?? by + 40) - by);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!observation) return;
    setErrorMsg(null);
    if (decision === "corregido" && !correctedClass) {
      setErrorMsg("Elegí la clase corregida antes de guardar.");
      return;
    }

    setIsSaving(true);
    try {
      await onValidate({
        observationId: observation.id,
        decision,
        validatedClassCode: decision === "corregido" ? correctedClass : null,
        validatedSeverity: decision === "rechazado" ? null : severity || null,
        technicalNote: note.trim() ? note.trim() : null,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "No se pudo guardar la validación.",
      );
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="space-y-4 rounded-[var(--radius-lg)] border border-line bg-surface p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-primary">
            Ficha de observación
          </p>
          <h3 className="text-base font-semibold text-ink">
            {observation.effective_class_label}
          </h3>
          {observation.effective_class_code !== observation.class_code && (
            <p className="text-xs text-ink-muted">
              Propuesta original IA: {observation.class_label}
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-medium text-white">
            {VALIDATION_STATUS_LABELS[observation.validation_status] ??
              observation.validation_status}
          </span>
          {observation.is_simulated && (
            <span className="rounded-full border border-warn/30 bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">
              {SIMULATED_RESULT_BANNER}
            </span>
          )}
        </div>
      </div>

      {/* Fotograma de evidencia + caja de detección */}
      <div className="relative overflow-hidden rounded-[var(--radius-lg)] border border-line bg-ink">
        {signedUrl ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={signedUrl}
              alt={`Fotograma de evidencia ${observation.effective_class_label}`}
              className="block h-auto w-full object-contain"
            />
            <svg
              viewBox={`0 0 ${frameW} ${frameH}`}
              preserveAspectRatio="none"
              aria-label="Recuadro de detección"
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              <rect
                x={bx}
                y={by}
                width={bw}
                height={bh}
                fill="none"
                stroke="#f59e0b"
                strokeWidth={Math.max(3, Math.round(frameW * 0.005))}
              />
            </svg>
          </>
        ) : (
          <div className="flex h-48 flex-col items-center justify-center p-4 text-center text-xs text-[#CBD5E1]">
            <p>Fotograma de evidencia: {observation.frame_storage_path.split("/").pop()}</p>
            <p className="mt-1 text-[11px] text-[#94A3B8]">
              Caja: x={bx}, y={by}, {bw}×{bh} px
            </p>
          </div>
        )}
      </div>

      {/* Metadatos técnicos */}
      <div className="grid gap-2 rounded-[var(--radius-lg)] bg-surface-muted p-3 text-xs text-ink-muted sm:grid-cols-2">
        <div>
          <span className="font-medium text-ink">Confianza de la detección:</span>{" "}
          {(Number(observation.confidence) * 100).toFixed(1)}%
        </div>
        <div>
          <span className="font-medium text-ink">Progresiva:</span>{" "}
          {formatChainageLabel(
            observation.chainage_km,
            observation.chainage_is_estimated,
          )}
        </div>
        <div>
          <span className="font-medium text-ink">Coordenadas:</span>{" "}
          {observation.lat !== null && observation.lon !== null
            ? `${observation.lat.toFixed(6)}, ${observation.lon.toFixed(6)} (Conf. ${observation.position_confidence})`
            : "Sin GPS"}
        </div>
        <div>
          <span className="font-medium text-ink">Modelo:</span>{" "}
          <code>{observation.model_name}</code> v{observation.model_version}
        </div>
      </div>

      {measures && measures.items.length > 0 && (
        <div data-testid="measures-box" className="rounded-[var(--radius-lg)] border border-info/30 bg-info-soft p-3 text-xs text-info">
          <p className="font-semibold">Medidas estimadas de apoyo</p>
          <ul className="mt-1 space-y-0.5">
            {measures.items.map((m) => (
              <li key={m.key}>
                {m.label}: {String(m.value).replace(".", ",")} {m.unit}{" "}
                <span className="text-info">(estimado ± {m.marginPct} %)</span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[11px] text-info">
            {measures.reference} No se estima profundidad ni ancho de fisura.
          </p>
        </div>
      )}

      <p className="text-[11px] text-ink-muted">{PRODUCT_LIMITATIONS_TEXT}</p>

      {/* Bandeja de validación */}
      {!canValidate ? (
        <p className="border-t border-line pt-3 text-xs text-ink-muted">
          Solo un validador o un administrador de la organización puede validar observaciones.
        </p>
      ) : (
      <form
        onSubmit={handleSubmit}
        className="space-y-3 border-t border-line pt-3"
      >
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">
          Validación profesional (append-only)
        </p>

        <div className="grid grid-cols-3 gap-2">
          {(
            [
              ["confirmado", "Confirmar"],
              ["corregido", "Corregir"],
              ["rechazado", "Rechazar"],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setDecision(val)}
              className={`rounded-[var(--radius-md)] border px-2.5 py-1.5 text-xs font-medium transition ${
                decision === val
                  ? "border-primary bg-primary text-white"
                  : "border-line-strong bg-surface text-ink hover:bg-surface-muted"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {decision === "corregido" && (
          <div>
            <label
              htmlFor="val-class-select"
              className="block text-xs font-medium text-ink-muted"
            >
              Clase corregida
            </label>
            <select
              id="val-class-select"
              value={correctedClass}
              onChange={(e) => setCorrectedClass(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong bg-surface px-2.5 py-1.5 text-xs"
            >
              {indicatorClasses.map((ic) => (
                <option key={ic.code} value={ic.code}>
                  {ic.label_es}
                </option>
              ))}
            </select>
          </div>
        )}

        {decision !== "rechazado" && (
          <div className="space-y-2">
            <SeverityPicker value={severity} onChange={setSeverity} />
            <SeverityGuide classCode={decision === "corregido" ? correctedClass : observation.effective_class_code} />
          </div>
        )}

        <div>
          <label
            htmlFor="val-note-input"
            className="block text-xs font-medium text-ink-muted"
          >
            Comentario técnico (opcional)
          </label>
          <textarea
            id="val-note-input"
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Ej. Fisura sellada previamente / falsa detección por sombra..."
            className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-2.5 py-1.5 text-xs"
          />
        </div>

        {errorMsg && (
          <p role="alert" className="text-xs text-danger">
            {errorMsg}
          </p>
        )}

        <button
          type="submit"
          disabled={isSaving}
          className="w-full rounded-[var(--radius-md)] bg-primary px-4 py-2 text-xs font-medium text-white hover:bg-primary-strong disabled:opacity-50"
        >
          {isSaving ? "Registrando validación..." : "Guardar validación"}
        </button>
      </form>
      )}

      {/* Historial inmutable */}
      {validations.length > 0 && (
        <div className="border-t border-line pt-3">
          <p className="text-xs font-semibold text-ink">
            Historial de validaciones ({validations.length})
          </p>
          <ul className="mt-2 space-y-1.5 text-xs text-ink-muted">
            {validations.map((v) => (
              <li
                key={v.id}
                className="rounded-[var(--radius-md)] border border-line bg-surface-muted px-3 py-1.5"
              >
                <div className="flex items-center justify-between">
                  <strong className="text-ink">
                    {VALIDATION_STATUS_LABELS[v.decision] ?? v.decision}
                    {v.validated_class_code ? ` → ${v.validated_class_code}` : ""}
                    {v.validated_severity ? ` (${v.validated_severity})` : ""}
                  </strong>
                  <span className="text-[11px] text-ink-muted">
                    <span data-testid="validation-method" className="mr-2 rounded bg-surface-muted px-1.5 py-0.5 text-[10px] font-medium text-ink">
                      {VALIDATION_METHOD_LABELS[v.method ?? "individual"] ?? v.method}
                    </span>
                    {new Date(v.validated_at).toLocaleString("es-AR")}
                  </span>
                </div>
                {v.technical_note && (
                  <p className="mt-0.5 text-[11px]">{v.technical_note}</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
