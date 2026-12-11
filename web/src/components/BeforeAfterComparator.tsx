"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  evaluateFrameDistanceWarning,
  type NearestFrameCandidate,
  type TimelineSurveyInfo,
} from "@/lib/timeline";

interface BeforeAfterComparatorProps {
  surveys: TimelineSurveyInfo[];
  initialSurveyAId: string;
  initialSurveyBId: string;
  initialChainageKm: number;
}

export function BeforeAfterComparator({
  surveys,
  initialSurveyAId,
  initialSurveyBId,
  initialChainageKm,
}: BeforeAfterComparatorProps) {
  const [surveyAId, setSurveyAId] = useState(initialSurveyAId);
  const [surveyBId, setSurveyBId] = useState(initialSurveyBId);
  const [chainageKm, setChainageKm] = useState(initialChainageKm.toFixed(3));
  const [maxDistanceM, setMaxDistanceM] = useState("10");
  const [viewMode, setViewMode] = useState<"side_by_side" | "slider">(
    "side_by_side",
  );
  const [sliderPct, setSliderPct] = useState(50);

  const [frameA, setFrameA] = useState<NearestFrameCandidate | null>(null);
  const [frameB, setFrameB] = useState<NearestFrameCandidate | null>(null);
  const [urlA, setUrlA] = useState<string | null>(null);
  const [urlB, setUrlB] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setSurveyAId(initialSurveyAId);
  }, [initialSurveyAId]);

  useEffect(() => {
    setSurveyBId(initialSurveyBId);
  }, [initialSurveyBId]);

  useEffect(() => {
    setChainageKm(initialChainageKm.toFixed(3));
  }, [initialChainageKm]);

  useEffect(() => {
    const km = Number(chainageKm);
    if (!surveyAId || !surveyBId || !Number.isFinite(km)) return;

    let cancelled = false;
    async function loadPair() {
      setLoading(true);
      try {
        const supabase = createClient();
        const [{ data: rawA }, { data: rawB }] = await Promise.all([
          supabase.rpc("find_nearest_frame_for_chainage", {
            p_survey_id: surveyAId,
            p_chainage_km: km,
          }),
          supabase.rpc("find_nearest_frame_for_chainage", {
            p_survey_id: surveyBId,
            p_chainage_km: km,
          }),
        ]);
        if (cancelled) return;

        const candA = (rawA as NearestFrameCandidate | null) ?? null;
        const candB = (rawB as NearestFrameCandidate | null) ?? null;
        setFrameA(candA);
        setFrameB(candB);

        const [signedA, signedB] = await Promise.all([
          candA?.is_uploaded_evidence
            ? supabase.storage
                .from("survey-frames")
                .createSignedUrl(candA.storage_path, 300)
            : Promise.resolve({ data: null }),
          candB?.is_uploaded_evidence
            ? supabase.storage
                .from("survey-frames")
                .createSignedUrl(candB.storage_path, 300)
            : Promise.resolve({ data: null }),
        ]);

        if (!cancelled) {
          setUrlA(signedA.data?.signedUrl ?? null);
          setUrlB(signedB.data?.signedUrl ?? null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadPair();
    return () => {
      cancelled = true;
    };
  }, [surveyAId, surveyBId, chainageKm]);

  const thresholdNum = Math.max(1, Number(maxDistanceM) || 10);
  const distEval = evaluateFrameDistanceWarning(frameA, frameB, thresholdNum);
  const surveyA = surveys.find((s) => s.id === surveyAId);
  const surveyB = surveys.find((s) => s.id === surveyBId);

  return (
    <section className="rounded-[var(--radius-lg)] border border-line bg-surface p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">
            Comparador antes / después por progresiva
          </h2>
          <p className="text-xs text-ink-muted">
            Fotograma más cercano de cada fecha con cálculo real de distancia
            geográfica entre tomas.
          </p>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setViewMode("side_by_side")}
            className={`rounded-[var(--radius-md)] px-3 py-1.5 text-xs font-medium ${
              viewMode === "side_by_side"
                ? "bg-primary text-white"
                : "border border-line-strong text-ink"
            }`}
          >
            Lado a lado
          </button>
          <button
            type="button"
            onClick={() => setViewMode("slider")}
            className={`rounded-[var(--radius-md)] px-3 py-1.5 text-xs font-medium ${
              viewMode === "slider"
                ? "bg-primary text-white"
                : "border border-line-strong text-ink"
            }`}
          >
            Deslizador
          </button>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-4">
        <div>
          <label className="block text-xs font-medium text-ink">
            Fecha A (Antes)
          </label>
          <select
            value={surveyAId}
            onChange={(e) => setSurveyAId(e.target.value)}
            className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-xs text-ink"
          >
            {surveys.map((s) => (
              <option key={s.id} value={s.id}>
                {s.survey_date} ({s.camera_model || "Cámara"})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-ink">
            Fecha B (Después)
          </label>
          <select
            value={surveyBId}
            onChange={(e) => setSurveyBId(e.target.value)}
            className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-xs text-ink"
          >
            {surveys.map((s) => (
              <option key={s.id} value={s.id}>
                {s.survey_date} ({s.camera_model || "Cámara"})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-ink">
            Progresiva objetivo (km)
          </label>
          <input
            type="number"
            step="0.010"
            value={chainageKm}
            onChange={(e) => setChainageKm(e.target.value)}
            className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-xs text-ink"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-ink">
            Aviso separación máx. (m)
          </label>
          <input
            type="number"
            min="1"
            step="1"
            value={maxDistanceM}
            onChange={(e) => setMaxDistanceM(e.target.value)}
            className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-xs text-ink"
          />
        </div>
      </div>

      {distEval.distanceM !== null && (
        <div
          className={`rounded-[var(--radius-lg)] border px-4 py-3 text-xs ${
            distEval.exceedsThreshold
              ? "border-warn/30 bg-warn-soft text-warn"
              : "border-ok/30 bg-ok-soft text-ok"
          }`}
        >
          <strong>Distancia real entre fotogramas:</strong>{" "}
          {distEval.distanceM.toFixed(2)} m
          {distEval.exceedsThreshold &&
            ` — Aviso: la separación supera el umbral de ${thresholdNum} m; los encuadres pueden no coincidir exactamente.`}
        </div>
      )}

      {loading ? (
        <p className="text-xs text-ink-muted">Buscando fotogramas cercanos...</p>
      ) : viewMode === "side_by_side" ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[
            { label: `Antes · ${surveyA?.survey_date ?? ""}`, cand: frameA, url: urlA },
            { label: `Después · ${surveyB?.survey_date ?? ""}`, cand: frameB, url: urlB },
          ].map((panel) => (
            <div
              key={panel.label}
              className="rounded-[var(--radius-lg)] border border-line bg-surface-muted p-3 space-y-2"
            >
              <p className="text-xs font-semibold text-ink">
                {panel.label}
              </p>
              {!panel.cand ? (
                <p className="text-xs text-ink-muted">
                  Sin fotogramas georreferenciados en este relevamiento.
                </p>
              ) : (
                <>
                  {panel.url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={panel.url}
                      alt={panel.label}
                      className="max-h-64 w-full rounded-[var(--radius-md)] border border-line object-contain bg-black"
                    />
                  ) : (
                    <div className="rounded-[var(--radius-md)] border border-dashed border-line-strong bg-surface p-4 text-xs text-ink-muted">
                      Fotograma sin evidencia subida a Storage (solo en caché
                      local durante el procesamiento).
                    </div>
                  )}
                  <div className="text-[11px] text-ink-muted space-y-0.5 font-mono">
                    <div>
                      km {Number(panel.cand.chainage_km).toFixed(3)} (desvío{" "}
                      {Number(panel.cand.chainage_diff_m).toFixed(1)} m)
                    </div>
                    <div>SHA-256: {panel.cand.sha256.slice(0, 18)}…</div>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          {urlA && urlB ? (
            <>
              <div className="relative h-72 w-full overflow-hidden rounded-[var(--radius-lg)] border border-line bg-black">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={urlB}
                  alt="Después"
                  className="h-full w-full object-contain"
                />
                <div
                  className="absolute inset-y-0 left-0 overflow-hidden border-r-2 border-white"
                  style={{ width: `${sliderPct}%` }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={urlA}
                    alt="Antes"
                    className="h-full w-full max-w-none object-contain"
                  />
                </div>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={sliderPct}
                onChange={(e) => setSliderPct(Number(e.target.value))}
                className="w-full"
              />
            </>
          ) : (
            <p className="rounded-[var(--radius-lg)] border border-dashed border-line-strong bg-surface-muted p-4 text-xs text-ink-muted">
              El modo deslizador requiere ambos fotogramas disponibles en{" "}
              <code>survey-frames</code>. Usá «Lado a lado» para ver los
              metadatos y SHA-256 disponibles.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
