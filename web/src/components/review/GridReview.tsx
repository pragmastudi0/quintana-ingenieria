"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ObservationMapRow } from "@/lib/export";
import { FrameWithBox } from "./FrameWithBox";

interface GridReviewProps {
  items: ObservationMapRow[];
  frameUrls: Record<string, string>;
  onConfirm: (ids: string[]) => Promise<void>;
  onOpen: (id: string) => void;
  /** Contenido extra junto al botón (p. ej. severidad para la selección). */
  footerExtra?: React.ReactNode;
}

/**
 * Grilla de la bandeja Alta: todas premarcadas como confirmadas. Un clic desmarca, doble clic
 * abre el detalle. El botón se habilita recién después de recorrer la grilla hasta el final.
 */
export function GridReview({ items, frameUrls, onConfirm, onOpen, footerExtra }: GridReviewProps) {
  const [unmarked, setUnmarked] = useState<Set<string>>(() => new Set());
  const [reachedEnd, setReachedEnd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const target = endRef.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setReachedEnd(true);
      },
      { root: scrollRef.current, threshold: 0.5 },
    );
    io.observe(target);
    return () => io.disconnect();
  }, []);

  const marked = useMemo(() => items.filter((i) => !unmarked.has(i.id)).map((i) => i.id), [items, unmarked]);

  function toggle(id: string) {
    setUnmarked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleConfirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(marked);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudieron confirmar las detecciones.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-[#526066]">
        Todas vienen marcadas como correctas. Tocá una para <strong>desmarcarla</strong> si está mal (queda
        pendiente para revisarla de a una). Doble clic abre el detalle.
      </p>
      <div ref={scrollRef} className="max-h-[70vh] overflow-y-auto rounded-xl border border-[#E3DFD6] bg-[#FAF9F6] p-2">
        <ul className="grid grid-cols-2 gap-2 md:grid-cols-3">
          {items.map((o, i) => {
            const isMarked = !unmarked.has(o.id);
            return (
              <li key={o.id}>
                <button
                  type="button"
                  aria-pressed={isMarked}
                  aria-label={`Detección ${i + 1}: ${o.effective_class_label}, confianza ${Math.round(Number(o.confidence) * 100)} %`}
                  onClick={() => toggle(o.id)}
                  onDoubleClick={() => onOpen(o.id)}
                  className={`relative block w-full overflow-hidden rounded-lg border-2 text-left transition ${
                    isMarked ? "border-emerald-600" : "border-[#C9C4B8] opacity-60"
                  }`}
                >
                  <FrameWithBox
                    src={frameUrls[o.frame_storage_path]}
                    bbox={o.bbox}
                    frameWidth={o.frame_width}
                    frameHeight={o.frame_height}
                    alt={`${o.effective_class_label}`}
                  />
                  <span
                    aria-hidden="true"
                    className={`absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full text-sm font-bold ${
                      isMarked ? "bg-emerald-600 text-white" : "bg-white text-[#526066]"
                    }`}
                  >
                    {isMarked ? "✓" : "–"}
                  </span>
                  <span className="block bg-white px-2 py-1 text-[11px] text-[#162328]">
                    {o.effective_class_label} · {Math.round(Number(o.confidence) * 100)} %
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div ref={endRef} data-testid="grid-end" className="h-2" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        {!reachedEnd ? (
          <p className="text-xs text-amber-800">Recorré la grilla hasta el final para habilitar la confirmación.</p>
        ) : (
          <p className="text-xs text-[#526066]">
            {marked.length} marcadas · {items.length - marked.length} quedan pendientes
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {footerExtra}
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!reachedEnd || busy || marked.length === 0}
            className="rounded-lg bg-[#0F3D4C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0B2E39] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {`Confirmar las ${marked.length} marcadas`}
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
