"use client";

import { pendingColor, type KmBucket } from "@/lib/review";

interface KmStripProps {
  buckets: KmBucket[];
  selectedKm: number | null;
  onSelect: (km: number | null) => void;
}

/** Un casillero por km, coloreado según los pendientes. Tocar uno filtra las bandejas. */
export function KmStrip({ buckets, selectedKm, onSelect }: KmStripProps) {
  if (buckets.length === 0) return null;
  const max = Math.max(...buckets.map((b) => b.pending));
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {buckets.map((b) => (
          <button
            key={b.km}
            type="button"
            aria-pressed={selectedKm === b.km}
            aria-label={`Kilómetro ${b.km}: ${b.pending} pendientes`}
            onClick={() => onSelect(selectedKm === b.km ? null : b.km)}
            className={`min-w-[3.25rem] rounded-md px-2 py-1 text-[11px] font-semibold text-white ${
              selectedKm === b.km ? "ring-2 ring-[#0F3D4C] ring-offset-1" : ""
            }`}
            style={{ backgroundColor: pendingColor(b.pending, max) }}
          >
            {b.km}
            <span className="ml-1 font-normal opacity-90">· {b.pending}</span>
          </button>
        ))}
        {selectedKm !== null && (
          <button
            type="button"
            onClick={() => onSelect(null)}
            className="rounded-md border border-[#C9C4B8] bg-white px-2 py-1 text-[11px] text-[#162328]"
          >
            Ver todos los km
          </button>
        )}
      </div>
      <p className="text-[11px] text-[#7A878C]">
        Verde: sin pendientes · ámbar: algunos · rojo: muchos. El número es la cantidad sin revisar.
      </p>
    </div>
  );
}
