"use client";

import Link from "next/link";
import { useState } from "react";
import {
  PROCESSING_STATUS_LABELS,
  SIMULATED_RESULT_BANNER,
} from "@/lib/domain";

export interface SegmentQualityStats {
  extracted?: number;
  discarded_blur?: number;
  discarded_exposure?: number;
  discarded_stopped?: number;
}

export interface GpsQualitySummary {
  gps_source?: string;
  sampling_mode?: string;
  gps_coverage_pct?: number;
  max_gps_gap_seconds?: number;
  gps_time_offset_seconds?: number;
  gps_sync_status?: string;
  gps_warning?: string | null;
  video_time_range?: { start?: string | null; end?: string | null };
  gpx_time_range?: { start?: string | null; end?: string | null };
  suggested_offset_seconds?: number | null;
  frames_extracted?: number;
  frames_discarded?: number;
  discarded_blur?: number;
  discarded_exposure?: number;
  discarded_stopped?: number;
  local_frames_bytes?: number;
  uploaded_evidence_bytes?: number;
  detector_mode?: string;
  detector_notice?: string | null;
  confidence_threshold?: number | null;
  segments?: Record<string, SegmentQualityStats>;
}

export interface ExistingRunRow {
  id: string;
  video_id: string;
  pipeline_version: string;
  model_name: string;
  model_version: string;
  is_simulated: boolean;
  license_status: string;
  status: string;
  frames_extracted?: number;
  frames_discarded?: number;
  detections_count?: number;
  processing_ms_total?: number | null;
  avg_ms_per_frame?: number | null;
  quality_summary?: GpsQualitySummary | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface ProcessingJobRow {
  id: string;
  run_id: string;
  video_id: string;
  job_type: string;
  segment_index: number;
  segment_start_seconds: number | null;
  segment_end_seconds: number | null;
  status: string;
  attempts: number;
  max_attempts: number;
  progress_pct: number;
  error_message: string | null;
  locked_by: string | null;
}

export interface ProcessingEventRow {
  id: string;
  run_id: string;
  from_status: string | null;
  to_status: string;
  message: string | null;
  created_at: string;
}

export interface VideoDerivativeSummary {
  id: string;
  run_id: string;
  source_video_id: string;
  source_sha256: string;
  calibration_id?: string | null;
  derivative_type: string;
  storage_path: string;
  sha256: string;
  file_size_bytes: number;
  width: number | null;
  height: number | null;
  duration_seconds: number | null;
  crf: number | null;
  encoding_ms: number | null;
  signed_url?: string | null;
  created_at: string;
}

export interface RunVideoSummary {
  id: string;
  chapterIndex: number;
  filename: string;
  sha256: string | null;
}

interface ProcessingRunsPanelProps {
  surveyId?: string;
  runs: ExistingRunRow[];
  jobs: ProcessingJobRow[];
  events: ProcessingEventRow[];
  videos: RunVideoSummary[];
  derivatives?: VideoDerivativeSummary[];
  busyRunId: string | null;
  onCancelRun: (runId: string) => Promise<void>;
  onRetryRun: (runId: string) => Promise<void>;
  onReprocessVideo: (
    videoId: string,
    modelName: string,
    modelVersion: string,
  ) => Promise<void>;
}

const ACTIVE_RUN_STATUSES = new Set([
  "video_recibido",
  "archivo_validado",
  "en_cola",
  "procesando",
  "analisis_geoespacial",
]);

const JOB_STATUS_LABELS: Record<string, string> = {
  queued: "En cola",
  running: "En ejecución",
  completed: "Completado",
  failed: "Fallido",
  cancelled: "Cancelado",
  not_implemented: "Paso no implementado todavía",
};

const GPS_SOURCE_LABELS: Record<string, string> = {
  gpx: "GPX externo",
  gpmf: "GPMF embebido",
  none: "Sin GPS (1 fotograma/s)",
};

function formatMegabytes(bytes: number | undefined): string {
  const safe = bytes ?? 0;
  return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUtcRange(
  range?: { start?: string | null; end?: string | null },
): string | null {
  if (!range?.start || !range?.end) return null;
  return `${range.start} → ${range.end}`;
}

const JOB_TYPE_LABELS: Record<string, string> = {
  validate_video: "Validación y SHA-256",
  process_video: "Validación y SHA-256",
  extract_frames: "Extracción de fotogramas",
  detect_defects: "Detección",
  render_labeled_video: "Video rotulado 1080p",
  recalculate_chainage: "Recálculo de progresivas",
};

function formatTimeRange(start: number | null, end: number | null): string {
  if (start === null) return "";
  const fmt = (sec: number) => {
    const mins = Math.floor(sec / 60);
    const rem = Math.round(sec % 60);
    return `${mins}:${String(rem).padStart(2, "0")}`;
  };
  return end !== null ? `${fmt(start)}–${fmt(end)}` : `desde ${fmt(start)}`;
}

function suggestNextVersion(current: string): string {
  const parts = current.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    return `${parts[0]}.${parts[1] + 1}.0`;
  }
  return `${current}-v2`;
}

export function isAnyRunActive(
  runs: ExistingRunRow[],
  jobs: ProcessingJobRow[] = [],
): boolean {
  return (
    runs.some((r) => ACTIVE_RUN_STATUSES.has(r.status)) ||
    jobs.some((j) => j.status === "queued" || j.status === "running")
  );
}

export function ProcessingRunsPanel({
  surveyId,
  runs,
  jobs,
  events,
  videos,
  derivatives = [],
  busyRunId,
  onCancelRun,
  onRetryRun,
  onReprocessVideo,
}: ProcessingRunsPanelProps) {
  const [expandedHistory, setExpandedHistory] = useState<Record<string, boolean>>(
    {},
  );
  const [reprocessVersions, setReprocessVersions] = useState<
    Record<string, string>
  >({});

  if (runs.length === 0) return null;

  const videoMap = new Map(videos.map((v) => [v.id, v]));

  return (
    <div className="rounded-[var(--radius-lg)] border border-line bg-surface p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold uppercase tracking-wider text-primary">
          Corridas de procesamiento ({runs.length})
        </h3>
        {isAnyRunActive(runs, jobs) && (
          <span className="text-xs font-medium text-primary">
            Actualizando estado automáticamente…
          </span>
        )}
      </div>

      <div className="mt-4 space-y-4">
        {runs.map((run) => {
          const video = videoMap.get(run.video_id);
          const runJobs = jobs
            .filter((j) => j.run_id === run.id)
            .sort((a, b) => a.segment_index - b.segment_index);
          const runEvents = events.filter((e) => e.run_id === run.id);
          const runDerivatives = derivatives.filter((d) => d.run_id === run.id);
          const completedJobs = runJobs.filter(
            (j) => j.status === "completed",
          ).length;
          const totalJobs = runJobs.length;
          const progressPct =
            totalJobs > 0 ? Math.round((completedJobs / totalJobs) * 100) : 0;
          const isActive = ACTIVE_RUN_STATUSES.has(run.status);
          const isBusy = busyRunId === run.id;
          const quality = run.quality_summary;
          const hasQualitySummary = Boolean(
            quality &&
              (quality.gps_source !== undefined ||
                quality.gps_coverage_pct !== undefined ||
                (run.frames_extracted ?? 0) > 0),
          );
          const failedJobWithError = runJobs.find(
            (j) => j.status === "failed" && j.error_message,
          );
          const isNonRecoverable = run.status === "error_no_recuperable";
          const segmentEntries = Object.entries(quality?.segments ?? {}).sort(
            (a, b) => Number(a[0]) - Number(b[0]),
          );
          const videoRangeLabel = formatUtcRange(quality?.video_time_range);
          const gpxRangeLabel = formatUtcRange(quality?.gpx_time_range);
          const nextVersionValue =
            reprocessVersions[run.id] ?? suggestNextVersion(run.model_version);
          const historyOpen = expandedHistory[run.id] ?? true;

          const statusBadgeClass =
            run.status === "paso_no_implementado"
              ? "bg-warn-soft text-warn border border-warn/30"
              : run.status === "error_recuperable" || isNonRecoverable
                ? "bg-danger-soft text-danger border border-danger/30"
                : "bg-primary text-white";

          return (
            <div
              key={run.id}
              className="space-y-3 rounded-[var(--radius-lg)] border border-line bg-surface-muted p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-ink">
                      {video
                        ? `Cap. ${video.chapterIndex} · ${video.filename}`
                        : `Corrida ${run.id.slice(0, 8)}`}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass}`}
                    >
                      {PROCESSING_STATUS_LABELS[run.status] ?? run.status}
                    </span>
                    {(run.is_simulated || run.model_name === "mock") && (
                      <span className="rounded-full border border-warn/30 bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">
                        {SIMULATED_RESULT_BANNER}
                      </span>
                    )}
                    {run.license_status === "internal_review" && (
                      <span className="rounded-full border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink">
                        Interno – licencia en revisión
                      </span>
                    )}
                  </div>

                  <p className="mt-1 text-xs text-ink-muted">
                    Modelo: <code>{run.model_name}</code> v{run.model_version} ·{" "}
                    Umbral:{" "}
                    <strong>
                      {quality?.confidence_threshold !== null &&
                      quality?.confidence_threshold !== undefined
                        ? Number(quality.confidence_threshold).toFixed(2)
                        : "se registra al empezar a analizar"}
                    </strong>{" "}
                    · Licencia: <code>{run.license_status}</code> · Pipeline v
                    {run.pipeline_version} · SHA-256:{" "}
                    <span title={video?.sha256 ?? "Pendiente"}>
                      {video?.sha256
                        ? `${video.sha256.slice(0, 16)}…`
                        : "Pendiente de cálculo"}
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {surveyId &&
                    (run.status === "revision_pendiente" ||
                      run.status === "finalizado") && (
                      <Link
                        href={`/relevamientos/${surveyId}/resultados`}
                        className="rounded-[var(--radius-md)] bg-primary px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-strong"
                      >
                        Ver resultados y mapa
                      </Link>
                    )}

                  {isActive && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onCancelRun(run.id)}
                      className="rounded-[var(--radius-md)] border border-danger/30 bg-surface px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger-soft disabled:opacity-50"
                    >
                      Cancelar
                    </button>
                  )}

                  {run.status === "error_recuperable" && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onRetryRun(run.id)}
                      className="rounded-[var(--radius-md)] bg-primary px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-strong disabled:opacity-50"
                    >
                      Reintentar
                    </button>
                  )}
                </div>
              </div>

              {(run.status === "error_recuperable" || isNonRecoverable) &&
                failedJobWithError && (
                  <div className="rounded-[var(--radius-md)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                    <strong>
                      {isNonRecoverable
                        ? "Error no recuperable:"
                        : "Motivo del error:"}
                    </strong>{" "}
                    {failedJobWithError.error_message}
                  </div>
                )}

              {quality?.gps_warning && (
                <div
                  role="alert"
                  className={`rounded-[var(--radius-md)] border px-3 py-2.5 text-xs ${
                    quality.gps_sync_status === "no_overlap"
                      ? "border-danger/30 bg-danger-soft text-danger"
                      : "border-warn/30 bg-warn-soft text-warn"
                  }`}
                >
                  <p className="font-semibold">{quality.gps_warning}</p>
                  <div className="mt-1 space-y-0.5 text-[11px]">
                    {videoRangeLabel && (
                      <p>
                        <strong>Rango del video:</strong> {videoRangeLabel}
                      </p>
                    )}
                    {gpxRangeLabel && (
                      <p>
                        <strong>Rango del GPX:</strong> {gpxRangeLabel}
                      </p>
                    )}
                    {quality.suggested_offset_seconds !== null &&
                      quality.suggested_offset_seconds !== undefined &&
                      quality.gps_sync_status === "no_overlap" && (
                        <p>
                          <strong>Desfase sugerido para alinearlos:</strong>{" "}
                          {quality.suggested_offset_seconds} s
                        </p>
                      )}
                  </div>
                </div>
              )}

              {quality?.detector_notice && !hasQualitySummary && (
                <div
                  role="alert"
                  className="rounded-[var(--radius-md)] border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn"
                >
                  <strong>Aviso detector:</strong> {quality.detector_notice}
                </div>
              )}

              {hasQualitySummary && quality && (
                <div className="rounded-[var(--radius-md)] border border-line bg-surface px-4 py-3 text-xs">
                  <p className="font-semibold text-primary">
                    Resumen de calidad GPS y fotogramas
                  </p>
                  <div className="mt-2 grid gap-2 text-ink-muted sm:grid-cols-2 md:grid-cols-3">
                    <div>
                      <span className="font-medium text-ink">
                        Fuente GPS:
                      </span>{" "}
                      {GPS_SOURCE_LABELS[quality.gps_source ?? "none"] ??
                        quality.gps_source}
                    </div>
                    <div>
                      <span className="font-medium text-ink">
                        Cobertura GPS:
                      </span>{" "}
                      {(quality.gps_coverage_pct ?? 0).toFixed(1)}%
                    </div>
                    <div>
                      <span className="font-medium text-ink">
                        Corte más largo:
                      </span>{" "}
                      {(quality.max_gps_gap_seconds ?? 0).toFixed(1)} s
                    </div>
                    <div>
                      <span className="font-medium text-ink">
                        Desfase aplicado:
                      </span>{" "}
                      {(quality.gps_time_offset_seconds ?? 0).toFixed(1)} s
                    </div>
                    <div>
                      <span className="font-medium text-ink">
                        Fotogramas guardados:
                      </span>{" "}
                      {quality.frames_extracted ?? run.frames_extracted ?? 0}
                    </div>
                    <div>
                      <span className="font-medium text-ink">
                        Descartados:
                      </span>{" "}
                      {quality.discarded_blur ?? 0} movidos ·{" "}
                      {quality.discarded_exposure ?? 0} exposición ·{" "}
                      {quality.discarded_stopped ?? 0} detenido
                    </div>
                    <div>
                      <span className="font-medium text-ink">
                        Espacio ocupado:
                      </span>{" "}
                      Caché local: {formatMegabytes(quality.local_frames_bytes)}{" "}
                      · Bucket survey-frames:{" "}
                      {formatMegabytes(quality.uploaded_evidence_bytes)}
                    </div>
                    {run.detections_count !== undefined && (
                      <div className="sm:col-span-2 md:col-span-3">
                        <span className="font-medium text-ink">
                          Observaciones agrupadas:
                        </span>{" "}
                        {run.detections_count === 0
                          ? "0 observaciones detectadas"
                          : `${run.detections_count} observación(es)`}
                        {run.avg_ms_per_frame !== null &&
                        run.avg_ms_per_frame !== undefined
                          ? ` · ${run.avg_ms_per_frame} ms/fotograma`
                          : ""}
                      </div>
                    )}
                    {quality.detector_notice && (
                      <div className="text-warn sm:col-span-2 md:col-span-3">
                        <strong>Aviso detector:</strong> {quality.detector_notice}
                      </div>
                    )}
                  </div>
                  {segmentEntries.length > 0 && (
                    <div className="mt-2 border-t border-line pt-2 text-[11px] text-ink-muted">
                      <span className="font-medium text-ink">
                        Fotogramas por tramo:
                      </span>{" "}
                      {segmentEntries
                        .map(
                          ([seg, st]) =>
                            `T${seg}: ${st.extracted ?? 0} (desc. ${
                              (st.discarded_blur ?? 0) +
                              (st.discarded_exposure ?? 0) +
                              (st.discarded_stopped ?? 0)
                            })`,
                        )
                        .join(" · ")}
                    </div>
                  )}
                </div>
              )}

              {totalJobs > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-ink-muted">
                    <span>
                      Trabajos por tramo completados: {completedJobs} /{" "}
                      {totalJobs}
                    </span>
                    <span>{progressPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
                    <div
                      className="h-full bg-primary transition-all"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {runJobs.map((job) => {
                      const timeRange = formatTimeRange(
                        job.segment_start_seconds,
                        job.segment_end_seconds,
                      );
                      return (
                        <div
                          key={job.id}
                          className="flex items-center justify-between rounded-[var(--radius-md)] border border-line bg-surface px-3 py-1.5 text-xs"
                        >
                          <span className="text-ink">
                            {JOB_TYPE_LABELS[job.job_type] ?? job.job_type} ·
                            Tramo {job.segment_index}
                            {timeRange ? ` (${timeRange})` : ""}
                          </span>
                          <span className="font-medium text-ink-muted">
                            {JOB_STATUS_LABELS[job.status] ?? job.status} (
                            {job.attempts}/{job.max_attempts})
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {runDerivatives.length > 0 && (
                <div className="rounded-[var(--radius-md)] border border-primary/25 bg-surface px-4 py-3 text-xs">
                  <p className="font-semibold text-primary">
                    Video rotulado descargable (copia derivada · original inmutable)
                  </p>
                  <div className="mt-2 space-y-2">
                    {runDerivatives.map((d) => (
                      <div
                        key={d.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-surface-muted px-3 py-2"
                      >
                        <div className="space-y-0.5 text-ink-muted">
                          <p className="font-medium text-ink">
                            {d.derivative_type} · {d.width ?? 1920}×{d.height ?? 1080} ·{" "}
                            {formatMegabytes(d.file_size_bytes)} · CRF {d.crf ?? 22}
                            {d.encoding_ms !== null
                              ? ` · ${(d.encoding_ms / 1000).toFixed(1)} s de codificación`
                              : ""}
                          </p>
                          <p className="text-[11px]">
                            SHA-256 derivado:{" "}
                            <code title={d.sha256}>{d.sha256.slice(0, 16)}…</code>{" "}
                            · SHA-256 original:{" "}
                            <code title={d.source_sha256}>
                              {d.source_sha256.slice(0, 16)}…
                            </code>
                          </p>
                        </div>
                        {d.signed_url ? (
                          <a
                            href={d.signed_url}
                            download={`rotulado-${d.run_id.slice(0, 8)}.mp4`}
                            className="rounded-[var(--radius-md)] bg-primary px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-strong"
                          >
                            Descargar video rotulado
                          </a>
                        ) : (
                          <span className="text-[11px] text-ink-muted">
                            Enlace firmado no disponible
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!isActive && (
                <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2 text-xs">
                  <span className="text-ink-muted">
                    Reprocesar con nueva versión sin borrar esta corrida:
                  </span>
                  <input
                    type="text"
                    aria-label={`Versión para reprocesar ${run.id}`}
                    value={nextVersionValue}
                    onChange={(e) =>
                      setReprocessVersions((prev) => ({
                        ...prev,
                        [run.id]: e.target.value,
                      }))
                    }
                    className="w-24 rounded border border-line-strong bg-surface px-2 py-1 text-xs"
                  />
                  <button
                    type="button"
                    disabled={isBusy || !nextVersionValue.trim()}
                    onClick={() =>
                      void onReprocessVideo(
                        run.video_id,
                        run.model_name,
                        nextVersionValue.trim(),
                      )
                    }
                    className="rounded-[var(--radius-md)] border border-primary bg-surface px-3 py-1 font-medium text-primary hover:bg-primary/5 disabled:opacity-50"
                  >
                    Reprocesar
                  </button>
                </div>
              )}

              {runEvents.length > 0 && (
                <div className="border-t border-line pt-2">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedHistory((prev) => ({
                        ...prev,
                        [run.id]: !historyOpen,
                      }))
                    }
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    {historyOpen
                      ? `Ocultar historial (${runEvents.length})`
                      : `Ver historial (${runEvents.length})`}
                  </button>
                  {historyOpen && (
                    <ul className="mt-2 space-y-1 text-xs text-ink-muted">
                      {runEvents.map((ev) => (
                        <li
                          key={ev.id}
                          className="flex flex-wrap items-baseline justify-between gap-2 rounded bg-surface px-2.5 py-1"
                        >
                          <span>
                            <strong className="text-ink">
                              {PROCESSING_STATUS_LABELS[ev.to_status] ??
                                ev.to_status}
                            </strong>
                            {ev.message ? ` — ${ev.message}` : ""}
                          </span>
                          <span className="text-[11px] text-ink-muted">
                            {new Date(ev.created_at).toLocaleTimeString("es-AR")}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
