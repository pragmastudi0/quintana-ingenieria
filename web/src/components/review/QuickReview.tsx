"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { IndicatorClassOption } from "@/components/ObservationEvidenceCard";
import type { ObservationMapRow } from "@/lib/export";
import { QUICK_CLASS_KEYS, formatKm } from "@/lib/review";
import type { SeverityLevel } from "@/lib/severity";
import { FrameWithBox } from "./FrameWithBox";
import { SeverityGuide } from "./SeverityGuide";
import { SeverityPicker } from "./SeverityPicker";

export interface QuickDecision {
  id: string;
  decision: "confirmado" | "corregido" | "rechazado";
  classCode: string | null;
  /** Severidad visual asignada (opcional). */
  severity?: SeverityLevel;
}

interface QuickReviewProps {
  items: ObservationMapRow[];
  frameUrls: Record<string, string>;
  /** URL firmada del video original, por id de video. */
  videoUrls: Record<string, string>;
  classes: IndicatorClassOption[];
  onDecide: (d: QuickDecision) => Promise<void>;
  /** Controles extra para la detección actual (p. ej. severidad). */
  renderExtra?: (item: ObservationMapRow) => React.ReactNode;
}

const SWIPE_PX = 80;
const CLIP_HALF_S = 1;

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.isContentEditable;
}

/**
 * Revisión rápida de a una (bandejas Media y Baja): C confirma, D descarta, 1–4 cambian la
 * clase, flechas navegan. En pantallas táctiles: deslizar a la derecha confirma, a la izquierda
 * descarta. Avanza sola a la siguiente.
 */
export function QuickReview({ items, frameUrls, videoUrls, classes, onDecide, renderExtra }: QuickReviewProps) {
  // Se toma una foto de la bandeja al abrirla: lo que se decide sigue contando en el progreso.
  const [queue] = useState<ObservationMapRow[]>(() => items);
  const [decided, setDecided] = useState<Record<string, true>>({});
  const [index, setIndex] = useState(0);
  const [selectedClass, setSelectedClass] = useState<string>(() => items[0]?.effective_class_code ?? "");
  const [zoom, setZoom] = useState<{ x: number; y: number } | null>(null);
  const [severity, setSeverity] = useState<SeverityLevel | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pointerStart = useRef<number | null>(null);

  const current = queue[index] ?? null;
  const doneCount = Object.keys(decided).length;
  const allDone = queue.length > 0 && doneCount >= queue.length;

  const goTo = useCallback(
    (next: number) => {
      const item = queue[next];
      if (!item) return;
      setIndex(next);
      setSelectedClass(item.effective_class_code);
      setZoom(null);
      setSeverity("");
    },
    [queue],
  );

  const findUndecided = useCallback(
    (from: number, step: 1 | -1, decidedNow: Record<string, true>) => {
      for (let k = 1; k <= queue.length; k += 1) {
        const i = (from + step * k + queue.length * k) % queue.length;
        if (!decidedNow[queue[i].id]) return i;
      }
      return -1;
    },
    [queue],
  );

  const decide = useCallback(
    async (kind: "confirmar" | "descartar") => {
      if (!current || busy || decided[current.id]) return;
      const corrected = kind === "confirmar" && selectedClass && selectedClass !== current.effective_class_code;
      const base: QuickDecision =
        kind === "descartar"
          ? { id: current.id, decision: "rechazado", classCode: null }
          : corrected
            ? { id: current.id, decision: "corregido", classCode: selectedClass }
            : { id: current.id, decision: "confirmado", classCode: null };
      const payload: QuickDecision = kind !== "descartar" && severity ? { ...base, severity } : base;
      setBusy(true);
      setError(null);
      try {
        await onDecide(payload);
        const nextDecided = { ...decided, [current.id]: true as const };
        setDecided(nextDecided);
        const next = findUndecided(index, 1, nextDecided);
        if (next >= 0) goTo(next);
      } catch (err) {
        setError(err instanceof Error ? err.message : "No se pudo guardar la decisión.");
      } finally {
        setBusy(false);
      }
    },
    [busy, current, decided, findUndecided, goTo, index, onDecide, selectedClass, severity],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "c") {
        e.preventDefault();
        void decide("confirmar");
      } else if (key === "d") {
        e.preventDefault();
        void decide("descartar");
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        const next = findUndecided(index, e.key === "ArrowRight" ? 1 : -1, decided);
        if (next >= 0) goTo(next);
      } else {
        const mapped = QUICK_CLASS_KEYS.find((k) => k.key === e.key);
        if (mapped && classes.some((c) => c.code === mapped.code)) {
          e.preventDefault();
          setSelectedClass(mapped.code);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [classes, decide, decided, findUndecided, goTo, index]);

  if (queue.length === 0) {
    return <p className="text-sm text-ink-muted">No quedan pendientes en esta bandeja.</p>;
  }

  const classLabel = classes.find((c) => c.code === selectedClass)?.label_es ?? current?.effective_class_label ?? "";
  const videoUrl = current ? videoUrls[current.video_id] : undefined;
  const clipStart = current ? Math.max(0, Math.round((current.timestamp_ms / 1000 - CLIP_HALF_S) * 10) / 10) : 0;
  const clipEnd = clipStart + CLIP_HALF_S * 2;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <div
          role="progressbar"
          aria-label="Avance de la bandeja"
          aria-valuemin={0}
          aria-valuemax={queue.length}
          aria-valuenow={doneCount}
          className="h-2 flex-1 overflow-hidden rounded-full bg-line"
        >
          <div className="h-full bg-ok transition-all" style={{ width: `${(doneCount / queue.length) * 100}%` }} />
        </div>
        <span className="text-xs text-ink-muted">
          {doneCount} de {queue.length}
        </span>
      </div>

      {allDone ? (
        <p className="rounded-[var(--radius-lg)] bg-ok-soft p-4 text-sm font-medium text-ok">
          Revisaste toda esta bandeja. ¡Bien!
        </p>
      ) : current ? (
        <div
          data-testid="quick-card"
          className="grid touch-pan-y gap-4 rounded-[var(--radius-lg)] border border-line bg-surface p-3 lg:grid-cols-3"
          onPointerDown={(e) => {
            pointerStart.current = e.clientX;
          }}
          onPointerUp={(e) => {
            const start = pointerStart.current;
            pointerStart.current = null;
            if (start === null) return;
            const dx = e.clientX - start;
            if (dx > SWIPE_PX) void decide("confirmar");
            else if (dx < -SWIPE_PX) void decide("descartar");
          }}
        >
          <div className="lg:col-span-2">
            <button
              type="button"
              aria-label={zoom ? "Alejar la imagen" : "Acercar la imagen"}
              className="block w-full cursor-zoom-in overflow-hidden rounded-[var(--radius-md)]"
              onClick={(e) => {
                if (zoom) {
                  setZoom(null);
                  return;
                }
                const rect = e.currentTarget.getBoundingClientRect();
                const x = rect.width ? ((e.clientX - rect.left) / rect.width) * 100 : 50;
                const y = rect.height ? ((e.clientY - rect.top) / rect.height) * 100 : 50;
                setZoom({ x, y });
              }}
            >
              <div
                className="transition-transform duration-200"
                style={zoom ? { transform: "scale(2.5)", transformOrigin: `${zoom.x}% ${zoom.y}%` } : undefined}
              >
                <FrameWithBox
                  src={frameUrls[current.frame_storage_path]}
                  bbox={current.bbox}
                  frameWidth={current.frame_width}
                  frameHeight={current.frame_height}
                  alt={`Fotograma de ${current.effective_class_label}`}
                />
              </div>
            </button>
          </div>

          <div className="space-y-3 text-sm">
            <div>
              <p data-testid="quick-class" className="text-lg font-semibold text-ink">
                {classLabel}
              </p>
              {selectedClass !== current.effective_class_code && (
                <p className="text-xs text-warn">El modelo dijo: {current.effective_class_label}</p>
              )}
              <p className="text-xs text-ink-muted">
                Confianza de la detección {Math.round(Number(current.confidence) * 100)} % ·{" "}
                {formatKm(current.chainage_km)}
              </p>
            </div>

            {videoUrl ? (
              <video
                key={current.id}
                data-testid="quick-clip"
                src={`${videoUrl}#t=${clipStart},${clipEnd}`}
                muted
                playsInline
                autoPlay
                controls
                preload="metadata"
                className="w-full rounded-[var(--radius-md)] bg-black"
                onTimeUpdate={(e) => {
                  const v = e.currentTarget;
                  if (v.currentTime >= clipEnd) v.currentTime = clipStart;
                }}
              />
            ) : (
              <p className="text-xs text-ink-muted">Sin video para mostrar el momento.</p>
            )}

            <SeverityPicker value={severity} onChange={setSeverity} compact label="Severidad visual (opcional)" />
            <SeverityGuide classCode={selectedClass || current.effective_class_code} />
            {renderExtra?.(current)}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide("descartar")}
                className="rounded-[var(--radius-md)] border border-danger/30 bg-danger-soft px-3 py-2 text-sm font-semibold text-danger hover:bg-danger-soft disabled:opacity-50"
              >
                Descartar <kbd className="ml-1 text-xs opacity-70">D</kbd>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide("confirmar")}
                className="rounded-[var(--radius-md)] bg-ok px-3 py-2 text-sm font-semibold text-white hover:bg-ok disabled:opacity-50"
              >
                Confirmar <kbd className="ml-1 text-xs opacity-80">C</kbd>
              </button>
            </div>
            <p className="text-[11px] leading-relaxed text-ink-muted">
              Teclas: C confirmar · D descartar ·{" "}
              {QUICK_CLASS_KEYS.map((k) => `${k.key} ${classes.find((c) => c.code === k.code)?.label_es ?? k.rdd}`).join(" · ")}{" "}
              · ← → navegar. En el celular: deslizá a la derecha para confirmar, a la izquierda para descartar.
            </p>
            {error && (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
