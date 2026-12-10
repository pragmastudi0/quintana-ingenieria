"use client";

import type { ObservationBbox } from "@/lib/export";

export function bboxRect(bbox: ObservationBbox | null | undefined) {
  const b = bbox ?? {};
  const x = b.x ?? b.x1 ?? 0;
  const y = b.y ?? b.y1 ?? 0;
  const w = b.w ?? Math.max(10, (b.x2 ?? x + 40) - x);
  const h = b.h ?? Math.max(10, (b.y2 ?? y + 40) - y);
  return { x, y, w, h };
}

interface FrameWithBoxProps {
  src: string | null | undefined;
  bbox: ObservationBbox | null | undefined;
  frameWidth: number | null | undefined;
  frameHeight: number | null | undefined;
  alt: string;
  className?: string;
}

/** Fotograma con la caja de la detección dibujada encima. */
export function FrameWithBox({ src, bbox, frameWidth, frameHeight, alt, className = "" }: FrameWithBoxProps) {
  const fw = frameWidth || 1920;
  const fh = frameHeight || 1080;
  const r = bboxRect(bbox);
  return (
    <div
      className={`relative overflow-hidden bg-[#162328] ${className}`}
      style={{ aspectRatio: `${fw} / ${fh}` }}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} className="absolute inset-0 h-full w-full object-cover" draggable={false} />
      ) : (
        <div className="absolute inset-0 animate-pulse bg-[#22343B]" aria-label={alt} />
      )}
      <svg
        viewBox={`0 0 ${fw} ${fh}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
      >
        <rect
          data-testid="detection-box"
          x={r.x}
          y={r.y}
          width={r.w}
          height={r.h}
          fill="none"
          stroke="#f59e0b"
          strokeWidth={Math.max(4, Math.round(fw * 0.006))}
        />
      </svg>
    </div>
  );
}
