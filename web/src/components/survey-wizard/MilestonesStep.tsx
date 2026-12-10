"use client";

import { useMemo, useRef, useState } from "react";
import type { CalibrationVersionRow } from "@/components/ChainageReferenceStep";
import {
  formatMmssSeconds,
  parseGpxText,
  previewChainageCalibration,
  type ChainageDirection,
  type ReferenceMilestoneDraft,
} from "@/lib/chainage";
import { saveMilestoneCalibration } from "@/lib/milestone-save";
import { createClient } from "@/lib/supabase/client";
import { WizardNav } from "@/components/survey-wizard/WizardSteps";

interface SignMark {
  kmInput: string;
  videoTimeSeconds: number | null;
  snapshotDataUrl: string | null;
  snapshotStoragePath: string | null;
  snapshotSha256: string | null;
}

function emptyMark(): SignMark {
  return {
    kmInput: "",
    videoTimeSeconds: null,
    snapshotDataUrl: null,
    snapshotStoragePath: null,
    snapshotSha256: null,
  };
}

function marksFromCalibration(cal: CalibrationVersionRow | null): SignMark[] {
  if (!cal) return [emptyMark()];
  const sorted = [...cal.milestones].sort((a, b) => a.slot.localeCompare(b.slot));
  const marks = sorted
    .filter((m) => m.method === "video_time")
    .map((m) => ({
      kmInput: String(m.km),
      videoTimeSeconds: m.video_time_seconds,
      snapshotDataUrl: null,
      snapshotStoragePath: m.snapshot_storage_path,
      snapshotSha256: m.snapshot_sha256,
    }));
  return marks.length > 0 ? marks : [emptyMark()];
}

function parseKm(raw: string): number | null {
  const cleaned = raw.trim().replace(",", ".");
  if (!cleaned) return null;
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
}

function toDraft(slot: "A" | "B", mark: SignMark): ReferenceMilestoneDraft {
  return {
    slot,
    km: parseKm(mark.kmInput),
    method: "video_time",
    videoTimeSeconds: mark.videoTimeSeconds,
    aheadOffsetMeters: 0,
    lat: null,
    lon: null,
  };
}

const MAX_MARKS = 2;

/**
 * Paso 3 (opcional): carteles de km vistos en el video. Solo km, instante y miniatura; el
 * cálculo completo (factor, confianza, coordenada, versiones) queda en «Detalles técnicos».
 */
export function MilestonesStep({
  orgId,
  surveyId,
  direction,
  gpsOffsetSeconds,
  gpxText,
  videoUrl,
  videoRecordedAtMs,
  primaryVideoId,
  activeCalibration,
  onBack,
  onDone,
}: {
  orgId: string;
  surveyId: string;
  direction: ChainageDirection;
  gpsOffsetSeconds: number;
  gpxText: string | null;
  videoUrl: string | null;
  videoRecordedAtMs: number | null;
  primaryVideoId: string | null;
  activeCalibration: CalibrationVersionRow | null;
  onBack: () => void;
  onDone: (saved: boolean) => Promise<void> | void;
}) {
  const initialMarks = useMemo(
    () => marksFromCalibration(activeCalibration),
    [activeCalibration],
  );
  const [marks, setMarks] = useState<SignMark[]>(initialMarks);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const gpxPoints = useMemo(() => (gpxText ? parseGpxText(gpxText) : []), [gpxText]);
  const syncAssumedStart = videoRecordedAtMs === null;
  const videoOrigin =
    videoRecordedAtMs ?? (gpxPoints.length > 0 ? gpxPoints[0].timestampMs : null);

  function updateMark(index: number, patch: Partial<SignMark>) {
    setDirty(true);
    setError(null);
    setMarks((prev) => prev.map((m, i) => (i === index ? { ...m, ...patch } : m)));
  }

  function captureInstant(index: number) {
    const el = videoRef.current;
    const seconds = el ? Number(el.currentTime.toFixed(1)) : 0;
    let dataUrl: string | null = null;
    if (el && el.videoWidth > 0 && el.videoHeight > 0) {
      try {
        const w = Math.min(960, el.videoWidth);
        const h = Math.round((el.videoHeight / el.videoWidth) * w);
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(el, 0, 0, w, h);
          dataUrl = canvas.toDataURL("image/jpeg", 0.85);
        }
      } catch {
        dataUrl = null;
      }
    }
    updateMark(index, { videoTimeSeconds: seconds, snapshotDataUrl: dataUrl });
  }

  async function handleNext() {
    const filled = marks.filter(
      (m) => m.kmInput.trim() !== "" || m.videoTimeSeconds !== null,
    );
    if (filled.length === 0 || !dirty) {
      await onDone(false);
      return;
    }
    const incomplete = filled.find(
      (m) => parseKm(m.kmInput) === null || m.videoTimeSeconds === null,
    );
    if (incomplete) {
      setError(
        "Completá el km de cada cartel y tocá «Usar este instante» con el video frenado frente al cartel.",
      );
      return;
    }
    if (gpxPoints.length === 0) {
      setError("Para usar los carteles hace falta el GPX del recorrido. Agregalo en «Archivos».");
      return;
    }

    const draftA = toDraft("A", filled[0]);
    const draftB = filled[1] ? toDraft("B", filled[1]) : null;
    const preview = previewChainageCalibration({
      points: gpxPoints,
      direction,
      milestoneA: draftA,
      milestoneB: draftB,
      videoOriginTimestampMs: videoOrigin,
      gpsOffsetSeconds,
      syncAssumedStart,
    });
    if (preview.error) {
      setError(`No pudimos ubicar el cartel en el recorrido: ${preview.error}`);
      return;
    }

    setIsSaving(true);
    try {
      const toSave = (mark: SignMark, draft: ReferenceMilestoneDraft) => ({
        draft,
        snapshotDataUrl: mark.snapshotDataUrl,
        snapshotStoragePath: mark.snapshotStoragePath,
        snapshotSha256: mark.snapshotSha256,
      });
      await saveMilestoneCalibration(createClient(), {
        orgId,
        surveyId,
        direction,
        milestoneA: toSave(filled[0], draftA),
        milestoneB: filled[1] && draftB ? toSave(filled[1], draftB) : null,
        preview,
        gpsOffsetSeconds,
        syncAssumedStart,
        videoId: primaryVideoId,
      });
      setDirty(false);
      await onDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudieron guardar los carteles.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">
          Paso 3 de 4 · Mojones (opcional)
        </p>
        <h2 className="mt-1 text-lg font-semibold text-ink">
          ¿Viste un cartel de km en el video?
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          Si viste uno, frená el video justo frente al cartel, escribí el km y tocá «Usar este
          instante». Mejora la ubicación de cada deterioro. Si no viste ninguno, seguí con
          «Siguiente».
        </p>
      </div>

      {!gpxText && (
        <p className="rounded-[var(--radius-md)] bg-warn-soft px-3 py-2 text-sm text-warn">
          Para usar los carteles hace falta el GPX del recorrido. Podés agregarlo en «Archivos» o
          seguir sin carteles.
        </p>
      )}

      {videoUrl ? (
        <video
          ref={videoRef}
          src={videoUrl}
          controls
          crossOrigin="anonymous"
          className="max-h-80 w-full rounded-[var(--radius-lg)] bg-black"
        />
      ) : (
        <p className="rounded-[var(--radius-md)] border border-dashed border-line-strong bg-surface-muted px-3 py-4 text-sm text-ink-muted">
          El video aparece acá cuando termina de subir.
        </p>
      )}

      <div className="space-y-3">
        {marks.map((mark, index) => (
          <div
            key={index}
            className="flex flex-wrap items-end gap-4 rounded-[var(--radius-lg)] border border-line bg-surface-muted p-4"
          >
            <label className="block text-sm">
              <span className="font-medium text-ink">Km del cartel</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label="Km del cartel"
                placeholder="ej. 12,5"
                value={mark.kmInput}
                onChange={(e) => updateMark(index, { kmInput: e.target.value })}
                className="mt-1 block w-32 rounded-[var(--radius-md)] border border-line-strong bg-surface px-3 py-2 text-sm"
              />
            </label>
            <button
              type="button"
              onClick={() => captureInstant(index)}
              disabled={!videoUrl}
              className="rounded-[var(--radius-md)] bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-strong disabled:opacity-50"
            >
              Usar este instante
            </button>
            {mark.videoTimeSeconds !== null && (
              <span className="text-sm text-ink">
                Instante: <strong>{formatMmssSeconds(mark.videoTimeSeconds)}</strong>
              </span>
            )}
            {mark.snapshotDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={mark.snapshotDataUrl}
                alt="Fotograma del cartel: confirmá que se ve el cartel"
                className="max-h-28 rounded border border-line object-contain"
              />
            ) : mark.snapshotStoragePath ? (
              <span className="text-xs text-ok">✓ Cartel guardado</span>
            ) : null}
            {index > 0 && (
              <button
                type="button"
                onClick={() => {
                  setDirty(true);
                  setMarks((prev) => prev.filter((_, i) => i !== index));
                }}
                className="text-xs text-ink-muted hover:text-danger"
              >
                Quitar
              </button>
            )}
          </div>
        ))}
        {marks.length < MAX_MARKS && (
          <button
            type="button"
            onClick={() => setMarks((prev) => [...prev, emptyMark()])}
            className="text-sm font-medium text-primary hover:underline"
          >
            + Agregar otro mojón
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="rounded-[var(--radius-md)] bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      )}

      <WizardNav
        onBack={onBack}
        onNext={() => void handleNext()}
        busy={isSaving}
        nextLabel={isSaving ? "Guardando…" : "Siguiente"}
      />
    </div>
  );
}
