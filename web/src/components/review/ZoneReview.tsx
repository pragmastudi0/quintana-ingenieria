"use client";

import { useState } from "react";
import type { ObservationMapRow } from "@/lib/export";
import { formatKm, representativeIds, type ProposedZone } from "@/lib/review";
import { FrameWithBox } from "./FrameWithBox";

interface ZoneReviewProps {
  zones: ProposedZone[];
  observations: ObservationMapRow[];
  frameUrls: Record<string, string>;
  maxGapM: number;
  onMaxGapChange: (m: number) => void;
  onDecide: (zone: ProposedZone, decision: "confirmado" | "rechazado", representativeIds: string[]) => Promise<void>;
  renderExtra?: (zone: ProposedZone) => React.ReactNode;
}

const PHOTO_LABELS = ["Inicio", "Medio", "Fin", "Mayor confianza"];

/** Zonas: detecciones seguidas de la misma clase que se validan juntas mirando 4 fotos. */
export function ZoneReview({ zones, observations, frameUrls, maxGapM, onMaxGapChange, onDecide, renderExtra }: ZoneReviewProps) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const byId = new Map(observations.map((o) => [o.id, o]));
  const selected = zones.find((z) => z.key === selectedKey) ?? null;
  const reps = selected
    ? representativeIds(selected.observationIds.map((id) => byId.get(id)).filter((o): o is ObservationMapRow => !!o))
    : [];

  async function decide(decision: "confirmado" | "rechazado") {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      await onDecide(selected, decision, reps);
      setSelectedKey(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo validar la zona.");
    } finally {
      setBusy(false);
    }
  }

  const kmShort = (z: ProposedZone) =>
    `${z.kmStart.toFixed(3).replace(".", ",")}–${z.kmEnd.toFixed(3).replace(".", ",")}`;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-xl text-xs text-[#526066]">
          Detecciones seguidas de la misma clase, a menos de {maxGapM} m entre sí. Mirá las 4 fotos y decidí por
          toda la zona; queda registrado en cada detección.
        </p>
        <label className="text-xs text-[#526066]">
          Distancia máxima entre detecciones (m)
          <input
            type="number"
            min={1}
            max={200}
            value={maxGapM}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && v > 0) onMaxGapChange(v);
            }}
            className="ml-2 w-20 rounded-lg border border-[#C9C4B8] px-2 py-1 text-sm"
          />
        </label>
      </div>

      {zones.length === 0 ? (
        <p className="text-sm text-[#526066]">No hay zonas propuestas con esta distancia.</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          <ul className="max-h-[60vh] space-y-1.5 overflow-y-auto">
            {zones.map((z, i) => (
              <li key={z.key}>
                <button
                  type="button"
                  onClick={() => setSelectedKey(z.key)}
                  aria-label={`Zona ${i + 1}: ${z.classLabel}, ${z.observationIds.length} detecciones`}
                  className={`w-full rounded-lg border px-3 py-2 text-left text-xs ${
                    z.key === selectedKey ? "border-[#0F3D4C] bg-[#0F3D4C]/5" : "border-[#DFDBD2] bg-white hover:border-[#0F3D4C]/50"
                  }`}
                >
                  <strong className="text-[#162328]">
                    {z.classLabel} · {z.observationIds.length}
                  </strong>
                  <span className="block text-[#526066]">{kmShort(z)}</span>
                </button>
              </li>
            ))}
          </ul>

          <div className="lg:col-span-2">
            {selected ? (
              <div className="space-y-3">
                <p className="text-sm font-semibold text-[#162328]">
                  {selected.classLabel}: {formatKm(selected.kmStart)} → {formatKm(selected.kmEnd)}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {reps.map((id, i) => {
                    const o = byId.get(id);
                    if (!o) return null;
                    return (
                      <figure key={id} data-testid="zone-photo" className="overflow-hidden rounded-lg border border-[#E3DFD6]">
                        <FrameWithBox
                          src={frameUrls[o.frame_storage_path]}
                          bbox={o.bbox}
                          frameWidth={o.frame_width}
                          frameHeight={o.frame_height}
                          alt={`${PHOTO_LABELS[i] ?? "Foto"} de la zona`}
                        />
                        <figcaption className="bg-white px-2 py-1 text-[11px] text-[#526066]">
                          {PHOTO_LABELS[i] ?? "Foto"} · {Math.round(Number(o.confidence) * 100)} %
                        </figcaption>
                      </figure>
                    );
                  })}
                </div>
                {renderExtra?.(selected)}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void decide("rechazado")}
                    className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm font-semibold text-red-800 disabled:opacity-50"
                  >
                    {`Descartar las ${selected.observationIds.length} de la zona`}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void decide("confirmado")}
                    className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    {`Confirmar las ${selected.observationIds.length} de la zona`}
                  </button>
                </div>
                {error && (
                  <p role="alert" className="text-xs text-red-700">
                    {error}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-sm text-[#526066]">Elegí una zona para ver sus fotos.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
