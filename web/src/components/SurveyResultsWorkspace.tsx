"use client";

import { useCallback, useMemo, useRef, useState } from "react";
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
}: SurveyResultsWorkspaceProps) {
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
      {/* Encabezado de corrida + exportaciones */}
      <section className="rounded-2xl border border-[#DFDBD2] bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold text-[#162328]">
                Resultados y validación · {routeLabel}
              </h1>
              {selectedRun && (
                <span className="rounded-full bg-[#0F3D4C] px-2.5 py-0.5 text-xs font-medium text-white">
                  {PROCESSING_STATUS_LABELS[selectedRun.status] ??
                    selectedRun.status}
                </span>
              )}
              {selectedRun?.is_simulated && (
                <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                  {SIMULATED_RESULT_BANNER}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-[#526066]">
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
                aria-label="Seleccionar corrida"
                value={selectedRunId}
                onChange={(e) => {
                  setSelectedRunId(e.target.value);
                  setSelectedObsId(null);
                }}
                className="rounded-lg border border-[#C9C4B8] bg-white px-2.5 py-1.5 text-xs"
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
            <button
              type="button"
              onClick={handleExportCsv}
              className="rounded-lg border border-[#C9C4B8] bg-white px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#FAF9F6]"
            >
              Exportar CSV
            </button>
            <button
              type="button"
              onClick={handleExportGeoJson}
              className="rounded-lg bg-[#0F3D4C] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B2E39]"
            >
              Exportar GeoJSON
            </button>
          </div>
        </div>

        {/* Filtros */}
        <div className="mt-4 grid gap-3 border-t border-[#EAE6DC] pt-4 sm:grid-cols-3">
          <div>
            <label
              htmlFor="filter-class"
              className="block text-[11px] font-medium text-[#526066]"
            >
              Filtrar por clase
            </label>
            <select
              id="filter-class"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] bg-white px-2.5 py-1.5 text-xs"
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
              className="block text-[11px] font-medium text-[#526066]"
            >
              Filtrar por estado
            </label>
            <select
              id="filter-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] bg-white px-2.5 py-1.5 text-xs"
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
              className="block text-[11px] font-medium text-[#526066]"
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
              className="mt-2 w-full accent-[#0F3D4C]"
            />
          </div>
        </div>
      </section>

      {canValidate && runObservations.length > 0 && (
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
      {videoUrl && (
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
      <ResultsMap
        trackGeoJson={trackGeoJson}
        observations={filteredObservations}
        selectedId={activeObservation?.id ?? null}
        onSelect={setSelectedObsId}
        kmBuckets={kmBuckets}
        selectedKm={selectedKm}
        onSelectKm={setSelectedKm}
      />

      {/* Lista ordenada por progresiva + Ficha de evidencia y validación */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-2 lg:col-span-5">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
            Observaciones ordenadas por progresiva ({filteredObservations.length})
          </p>

          {filteredObservations.length === 0 ? (
            <div className="rounded-xl border border-[#DFDBD2] bg-white p-5 text-xs text-[#526066]">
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
                      className={`w-full rounded-xl border p-3 text-left text-xs transition ${
                        isSelected
                          ? "border-[#0F3D4C] bg-[#0F3D4C]/5 ring-1 ring-[#0F3D4C]"
                          : "border-[#DFDBD2] bg-white hover:border-[#0F3D4C]/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-[#162328]">
                          {obs.effective_class_label}
                        </strong>
                        <span className="rounded-full bg-[#EFECE4] px-2 py-0.5 text-[11px] font-medium text-[#162328]">
                          {VALIDATION_STATUS_LABELS[obs.validation_status] ??
                            obs.validation_status}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-[#526066]">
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

        <div ref={evidenceRef} className="scroll-mt-4 lg:col-span-7">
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
    </div>
  );
}
