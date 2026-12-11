"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CalibrationVersionRow } from "@/components/ChainageReferenceStep";
import {
  ObservationEvidenceCard,
  type IndicatorClassOption,
} from "@/components/ObservationEvidenceCard";
import type { ExistingRunRow } from "@/components/ProcessingRunsPanel";
import { ResultsMap } from "@/components/ResultsMap";
import { ReviewPanel } from "@/components/review/ReviewPanel";
import type { QuickDecision } from "@/components/review/QuickReview";
import { VideoOverlayPlayer } from "@/components/VideoOverlayPlayer";
import type { ChainageDirection } from "@/lib/chainage";
import {
  PROCESSING_STATUS_LABELS,
  SIMULATED_RESULT_BANNER,
  formatChainageLabel,
} from "@/lib/domain";
import {
  VALIDATION_STATUS_LABELS,
  observationsToCsv,
  observationsToGeoJson,
  type ObservationMapRow,
  type ObservationValidationRow,
  type TrackLineGeoJson,
} from "@/lib/export";
import {
  DEFAULT_TIERS,
  kmBuckets as computeKmBuckets,
  type ConfidenceTiers,
  type ProposedZone,
} from "@/lib/review";
import type { MeasuresResult } from "@/lib/measures";
import { createClient } from "@/lib/supabase/client";
import { useSurveyTabNavigate } from "@/components/survey/SurveyTabs";
import { REVIEW_COUNTS_EVENT, reviewCounts, trackLengthKm, type ReviewCounts } from "@/lib/survey-summary";

/** Parte de la ficha que muestra esta instancia; «all» conserva la pantalla completa. */
export type ResultsSection = "all" | "summary" | "video" | "deterioros" | "export";

interface SurveyResultsWorkspaceProps {
  surveyId: string;
  routeLabel: string;
  runs: ExistingRunRow[];
  initialObservations: ObservationMapRow[];
  initialValidations: ObservationValidationRow[];
  indicatorClasses: IndicatorClassOption[];
  trackGeoJson: TrackLineGeoJson | null;
  direction?: ChainageDirection;
  gpsOffsetSeconds?: number;
  durationSeconds?: number | null;
  videoUrl?: string | null;
  isDerivativeVideo?: boolean;
  gpxText?: string | null;
  activeCalibration?: CalibrationVersionRow | null;
  /** Auditoría A-03: rol validator o admin en la organización del relevamiento. */
  canValidate?: boolean;
  /** Umbrales de bandeja calculados con las validaciones de la organización. */
  confidenceTiers?: ConfidenceTiers;
  /** URL firmada del video original de cada capítulo (mini-video de la revisión rápida). */
  videoUrlsById?: Record<string, string>;
  /** Medidas estimadas por observación (solo las que tienen referencia confiable). */
  measuresById?: Record<string, MeasuresResult>;
  /** Parte de la ficha a mostrar (por defecto, todo junto como antes). */
  section?: ResultsSection;
  /** Cambia de pestaña en la ficha (botón «Revisar deterioros» del resumen). */
  onNavigateTab?: (tab: string) => void;
}

function downloadBlob(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function SurveyResultsWorkspace({
  surveyId,
  routeLabel,
  runs: initialRuns,
  initialObservations,
  initialValidations,
  indicatorClasses,
  trackGeoJson,
  direction = "ascendente",
  gpsOffsetSeconds = 0,
  durationSeconds = null,
  videoUrl = null,
  isDerivativeVideo = false,
  gpxText = null,
  activeCalibration = null,
  canValidate = true,
  confidenceTiers = DEFAULT_TIERS,
  videoUrlsById = {},
  measuresById = {},
  section = "all",
  onNavigateTab,
}: SurveyResultsWorkspaceProps) {
  const tabNavigate = useSurveyTabNavigate();
  const navigateTab = onNavigateTab ?? tabNavigate;
  const show = (part: Exclude<ResultsSection, "all">) => section === "all" || section === part;
  const evidenceRef = useRef<HTMLDivElement | null>(null);
  const [selectedKm, setSelectedKm] = useState<number | null>(null);
  const [runs, setRuns] = useState<ExistingRunRow[]>(initialRuns);
  const [observations, setObservations] =
    useState<ObservationMapRow[]>(initialObservations);
  const [validations, setValidations] =
    useState<ObservationValidationRow[]>(initialValidations);

  const [selectedRunId, setSelectedRunId] = useState<string>(() => {
    const ready = initialRuns.find(
      (r) => r.status === "revision_pendiente" || r.status === "finalizado",
    );
    return ready?.id ?? initialRuns[0]?.id ?? "";
  });

  const [classFilter, setClassFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [minConfidence, setMinConfidence] = useState<number>(0);
  const [selectedObsId, setSelectedObsId] = useState<string | null>(
    () => initialObservations[0]?.id ?? null,
  );

  const selectedRun = runs.find((r) => r.id === selectedRunId) ?? null;

  // Nunca mezclar corridas simuladas con reales en mapa ni en bandeja
  const runObservations = useMemo(() => {
    const base = selectedRunId
      ? observations.filter((o) => o.run_id === selectedRunId)
      : observations;

    return [...base].sort((a, b) => {
      const ca = a.chainage_km ?? Number.MAX_SAFE_INTEGER;
      const cb = b.chainage_km ?? Number.MAX_SAFE_INTEGER;
      if (ca !== cb) return ca - cb;
      return a.timestamp_ms - b.timestamp_ms;
    });
  }, [observations, selectedRunId]);

  const filteredObservations = useMemo(() => {
    return runObservations.filter((obs) => {
      if (classFilter !== "all" && obs.effective_class_code !== classFilter) {
        return false;
      }
      if (statusFilter !== "all" && obs.validation_status !== statusFilter) {
        return false;
      }
      if (Number(obs.confidence) * 100 < minConfidence) {
        return false;
      }
      return true;
    });
  }, [runObservations, classFilter, statusFilter, minConfidence]);

  const activeObservation =
    filteredObservations.find((o) => o.id === selectedObsId) ??
    filteredObservations[0] ??
    null;

  const activeValidations = useMemo(() => {
    if (!activeObservation) return [];
    return validations
      .filter((v) => v.observation_id === activeObservation.id)
      .sort(
        (a, b) =>
          new Date(b.validated_at).getTime() -
          new Date(a.validated_at).getTime(),
      );
  }, [validations, activeObservation]);

  const validatedCount = runObservations.filter(
    (o) => o.validation_status !== "detectado_por_ia",
  ).length;

  // Las pestañas de la ficha son instancias separadas: Deterioros avisa sus conteos
  // para que Resumen y el contador de la pestaña sigan al día sin recargar.
  const ownCounts = useMemo(() => reviewCounts(runObservations), [runObservations]);
  const [liveCounts, setLiveCounts] = useState<ReviewCounts | null>(null);
  useEffect(() => {
    if (section !== "deterioros") return;
    window.dispatchEvent(new CustomEvent(REVIEW_COUNTS_EVENT, { detail: { surveyId, counts: ownCounts } }));
  }, [section, surveyId, ownCounts]);
  useEffect(() => {
    if (section !== "summary") return;
    const onCounts = (e: Event) => {
      const d = (e as CustomEvent<{ surveyId: string; counts: ReviewCounts }>).detail;
      if (d.surveyId === surveyId) setLiveCounts(d.counts);
    };
    window.addEventListener(REVIEW_COUNTS_EVENT, onCounts);
    return () => window.removeEventListener(REVIEW_COUNTS_EVENT, onCounts);
  }, [section, surveyId]);
  const counts = liveCounts ?? ownCounts;
  const kmTraveled = useMemo(() => trackLengthKm(trackGeoJson), [trackGeoJson]);

  async function refreshFromSupabase() {
    const supabase = createClient();
    const obsIds = observations.map((o) => o.id);
    const [{ data: freshRuns }, { data: freshObs }, { data: freshVals }] =
      await Promise.all([
        supabase
          .from("processing_runs")
          .select(
            "id, video_id, pipeline_version, model_name, model_version, is_simulated, license_status, status, frames_extracted, frames_discarded, detections_count, processing_ms_total, avg_ms_per_frame, quality_summary, started_at, completed_at, created_at",
          )
          .eq("survey_id", surveyId)
          .order("created_at", { ascending: false }),
        supabase
          .from("observations_map_view")
          .select("*")
          .eq("survey_id", surveyId),
        obsIds.length > 0
          ? supabase
              .from("observation_validations")
              .select("*")
              .in("observation_id", obsIds)
              .order("validated_at", { ascending: false })
          : Promise.resolve({ data: [] }),
      ]);

    if (Array.isArray(freshRuns)) setRuns(freshRuns as ExistingRunRow[]);
    if (Array.isArray(freshObs)) {
      setObservations(freshObs as ObservationMapRow[]);
    }
    if (Array.isArray(freshVals)) {
      setValidations(freshVals as ObservationValidationRow[]);
    }
  }

  async function handleValidate(payload: {
    observationId: string;
    decision: "confirmado" | "corregido" | "rechazado";
    validatedClassCode: string | null;
    validatedSeverity: string | null;
    technicalNote: string | null;
  }) {
    const supabase = createClient();
    const { error } = await supabase.rpc("validate_observation", {
      p_observation_id: payload.observationId,
      p_decision: payload.decision,
      p_validated_class_code: payload.validatedClassCode,
      p_validated_severity: payload.validatedSeverity,
      p_technical_note: payload.technicalNote,
    });
    if (error) {
      throw new Error(error.message);
    }
    await refreshFromSupabase();
  }

  async function rpcOrThrow(fn: string, args: Record<string, unknown>) {
    const supabase = createClient();
    const { error } = await supabase.rpc(fn, args);
    if (error) throw new Error(error.message);
  }

  async function handleGridConfirm(ids: string[], severity: string | null) {
    await rpcOrThrow("confirm_observations_grid", { p_observation_ids: ids, p_validated_severity: severity });
    await refreshFromSupabase();
  }

  async function handleQuickDecide(d: QuickDecision) {
    await rpcOrThrow("validate_observation", {
      p_observation_id: d.id,
      p_decision: d.decision,
      p_validated_class_code: d.classCode,
      p_validated_severity: d.severity ?? null,
      p_technical_note: null,
      p_method: "individual",
    });
    await refreshFromSupabase();
  }

  async function handleZoneDecide(
    zone: ProposedZone,
    decision: "confirmado" | "rechazado",
    representativeIds: string[],
    maxGapM: number,
    severity: string | null,
  ) {
    await rpcOrThrow("validate_zone", {
      p_run_id: selectedRunId,
      p_class_code: zone.classCode,
      p_observation_ids: zone.observationIds,
      p_representative_ids: representativeIds,
      p_decision: decision,
      p_validated_severity: severity,
      p_max_gap_m: maxGapM,
    });
    await refreshFromSupabase();
  }

  async function handleCloseReview() {
    await rpcOrThrow("close_run_review", { p_run_id: selectedRunId });
    await refreshFromSupabase();
  }

  const signFrames = useCallback(async (paths: string[]) => {
    const supabase = createClient();
    const { data } = await supabase.storage.from("survey-frames").createSignedUrls(paths, 900);
    const out: Record<string, string> = {};
    for (const item of data ?? []) {
      if (item.path && item.signedUrl) out[item.path] = item.signedUrl;
    }
    return out;
  }, []);

  function openObservation(id: string) {
    setClassFilter("all");
    setStatusFilter("all");
    setMinConfidence(0);
    setSelectedObsId(id);
    evidenceRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }

  const kmBuckets = useMemo(() => computeKmBuckets(runObservations), [runObservations]);

  function handleExportCsv() {
    const csv = observationsToCsv(filteredObservations);
    downloadBlob(
      `observaciones_${surveyId.slice(0, 8)}.csv`,
      csv,
      "text/csv;charset=utf-8",
    );
  }

  function handleExportGeoJson() {
    const fc = observationsToGeoJson(filteredObservations, trackGeoJson);
    downloadBlob(
      `observaciones_${surveyId.slice(0, 8)}.geojson`,
      JSON.stringify(fc, null, 2),
      "application/geo+json;charset=utf-8",
    );
  }

  return (
    <div className="space-y-6">
      {section === "summary" && (
        <section className="space-y-4">
          <ul aria-label="Resumen del relevamiento" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: "Recorridos", value: kmTraveled !== null ? `${kmTraveled.toFixed(1).replace(".", ",")} km` : "—" },
              { label: "Deterioros detectados", value: String(counts.total) },
              { label: "Revisados", value: String(counts.reviewed) },
              { label: "Para revisar", value: String(counts.pending) },
            ].map((m) => (
              <li key={m.label} className="rounded-[var(--radius-lg)] border border-line bg-surface p-4">
                <p className="text-xs font-medium text-ink-muted">{m.label}</p>
                <p className="num mt-1 text-2xl font-semibold text-ink">{m.value}</p>
              </li>
            ))}
          </ul>
          {counts.total > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => navigateTab("deterioros")}
                className="inline-flex min-h-11 items-center rounded-[var(--radius-md)] bg-primary px-5 text-sm font-semibold text-on-primary hover:bg-primary-strong"
              >
                Revisar deterioros
              </button>
              {selectedRun?.is_simulated && (
                <span className="rounded-full border border-warn/30 bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">
                  {SIMULATED_RESULT_BANNER}
                </span>
              )}
            </div>
          )}
        </section>
      )}

      {section === "export" && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex min-h-11 items-center rounded-[var(--radius-md)] border border-line-strong bg-surface px-4 text-sm font-semibold text-ink hover:bg-surface-muted"
          >
            Descargar planilla de deterioros (CSV)
          </button>
          <button
            type="button"
            onClick={handleExportGeoJson}
            className="inline-flex min-h-11 items-center rounded-[var(--radius-md)] border border-line-strong bg-surface px-4 text-sm font-semibold text-ink hover:bg-surface-muted"
          >
            Descargar mapa de deterioros (GeoJSON)
          </button>
        </div>
      )}

      {show("deterioros") && (
      <section className="rounded-[var(--radius-lg)] border border-line bg-surface p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              {section === "all" ? (
                <h1 className="text-lg font-semibold text-ink">
                  Resultados y validación · {routeLabel}
                </h1>
              ) : (
                <h2 className="text-lg font-semibold text-ink">Deterioros</h2>
              )}
              {selectedRun && (
                <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-medium text-white">
                  {PROCESSING_STATUS_LABELS[selectedRun.status] ??
                    selectedRun.status}
                </span>
              )}
              {selectedRun?.is_simulated && (
                <span className="rounded-full border border-warn/30 bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">
                  {SIMULATED_RESULT_BANNER}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-ink-muted">
              Progreso de validación:{" "}
              <strong>
                {validatedCount} / {runObservations.length}
              </strong>{" "}
              observaciones validadas
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {runs.length > 1 && (
              <select
                aria-label="Seleccionar procesamiento"
                value={selectedRunId}
                onChange={(e) => {
                  setSelectedRunId(e.target.value);
                  setSelectedObsId(null);
                }}
                className="rounded-[var(--radius-md)] border border-line-strong bg-surface px-2.5 py-1.5 text-xs"
              >
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.model_name} v{r.model_version} ·{" "}
                    {r.is_simulated ? "[Simulado]" : "[Real]"} ·{" "}
                    {PROCESSING_STATUS_LABELS[r.status] ?? r.status}
                  </option>
                ))}
              </select>
            )}
            {section === "all" && (<>
            <button
              type="button"
              onClick={handleExportCsv}
              className="rounded-[var(--radius-md)] border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-muted"
            >
              Exportar CSV
            </button>
            <button
              type="button"
              onClick={handleExportGeoJson}
              className="rounded-[var(--radius-md)] bg-primary px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-strong"
            >
              Exportar GeoJSON
            </button>
            </>)}
          </div>
        </div>

        {/* Filtros */}
        <div className="mt-4 grid gap-3 border-t border-line pt-4 sm:grid-cols-3">
          <div>
            <label
              htmlFor="filter-class"
              className="block text-[11px] font-medium text-ink-muted"
            >
              Filtrar por clase
            </label>
            <select
              id="filter-class"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong bg-surface px-2.5 py-1.5 text-xs"
            >
              <option value="all">Todas las clases</option>
              {indicatorClasses.map((ic) => (
                <option key={ic.code} value={ic.code}>
                  {ic.label_es}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="filter-status"
              className="block text-[11px] font-medium text-ink-muted"
            >
              Filtrar por estado
            </label>
            <select
              id="filter-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong bg-surface px-2.5 py-1.5 text-xs"
            >
              <option value="all">Todos los estados</option>
              <option value="detectado_por_ia">Detectado por IA</option>
              <option value="confirmado">Confirmado</option>
              <option value="corregido">Corregido</option>
              <option value="rechazado">Rechazado</option>
              <option value="no_revisado">No revisado</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="filter-confidence"
              className="block text-[11px] font-medium text-ink-muted"
            >
              Confianza mínima: {minConfidence}%
            </label>
            <input
              id="filter-confidence"
              type="range"
              min={0}
              max={95}
              step={5}
              value={minConfidence}
              onChange={(e) => setMinConfidence(Number(e.target.value))}
              className="mt-2 w-full accent-primary"
            />
          </div>
        </div>
      </section>
      )}

      {show("deterioros") && canValidate && runObservations.length > 0 && (
        <ReviewPanel
          observations={runObservations}
          tiers={confidenceTiers}
          classes={indicatorClasses}
          videoUrls={videoUrlsById}
          canClose={selectedRun?.status === "revision_pendiente"}
          onGridConfirm={handleGridConfirm}
          onQuickDecide={handleQuickDecide}
          onZoneDecide={handleZoneDecide}
          onCloseReview={handleCloseReview}
          onOpenObservation={openObservation}
          signFrames={signFrames}
          selectedKm={selectedKm}
          onSelectedKmChange={setSelectedKm}
        />
      )}

      {/* Reproductor sincronizado con superposición y minimapa */}
      {show("video") && videoUrl && (
        <VideoOverlayPlayer
          videoUrl={videoUrl}
          isDerivativeVideo={isDerivativeVideo}
          routeLabel={routeLabel}
          direction={direction}
          durationSeconds={durationSeconds}
          gpxText={gpxText}
          gpsOffsetSeconds={gpsOffsetSeconds}
          activeCalibration={activeCalibration}
          observations={filteredObservations}
          trackGeoJson={trackGeoJson}
          selectedObservationId={activeObservation?.id ?? null}
          onSelectObservation={setSelectedObsId}
        />
      )}

      {/* Mapa MapLibre */}
      {show("video") && (
      <ResultsMap
        trackGeoJson={trackGeoJson}
        observations={filteredObservations}
        selectedId={activeObservation?.id ?? null}
        onSelect={setSelectedObsId}
        kmBuckets={kmBuckets}
        selectedKm={selectedKm}
        onSelectKm={setSelectedKm}
      />
      )}

      {/* Lista ordenada por progresiva + Ficha de evidencia y validación */}
      {(show("deterioros") || section === "video") && (
      <div className="grid gap-6 lg:grid-cols-12">
        {show("deterioros") && (
        <div className="space-y-2 lg:col-span-5">
          <p className="text-xs font-semibold uppercase tracking-wider text-primary">
            Deterioros ordenados por Progresiva (km) ({filteredObservations.length})
          </p>

          {filteredObservations.length === 0 ? (
            <div className="rounded-[var(--radius-lg)] border border-line bg-surface p-5 text-xs text-ink-muted">
              No hay observaciones para los filtros seleccionados.
            </div>
          ) : (
            <ul className="max-h-[540px] space-y-2 overflow-y-auto pr-1">
              {filteredObservations.map((obs) => {
                const isSelected = activeObservation?.id === obs.id;
                return (
                  <li key={obs.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedObsId(obs.id)}
                      className={`w-full rounded-[var(--radius-lg)] border p-3 text-left text-xs transition ${
                        isSelected
                          ? "border-primary bg-primary/5 ring-1 ring-primary"
                          : "border-line bg-surface hover:border-primary/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-ink">
                          {obs.effective_class_label}
                        </strong>
                        <span className="rounded-full bg-surface-muted px-2 py-0.5 text-[11px] font-medium text-ink">
                          {VALIDATION_STATUS_LABELS[obs.validation_status] ??
                            obs.validation_status}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-ink-muted">
                        {formatChainageLabel(
                          obs.chainage_km,
                          obs.chainage_is_estimated,
                        )}{" "}
                        · confianza de la detección {(Number(obs.confidence) * 100).toFixed(0)} % ·{" "}
                        {(obs.timestamp_ms / 1000).toFixed(1)} s
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        )}

        <div ref={evidenceRef} className={`scroll-mt-4 ${section === "video" ? "lg:col-span-12" : "lg:col-span-7"}`}>
          <ObservationEvidenceCard
            observation={activeObservation}
            validations={activeValidations}
            indicatorClasses={indicatorClasses}
            onValidate={handleValidate}
            canValidate={canValidate}
            measures={activeObservation ? (measuresById[activeObservation.id] ?? null) : null}
          />
        </div>
      </div>
      )}
    </div>
  );
}
