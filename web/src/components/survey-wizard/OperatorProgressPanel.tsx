"use client";

import Link from "next/link";
import type {
  ProcessingJobRow,
  VideoDerivativeSummary,
} from "@/components/ProcessingRunsPanel";
import {
  OPERATOR_STAGE_STEPS,
  formatEta,
  type OperatorNotice,
  type OperatorProgress,
} from "@/lib/operator-ui";

export function NoticeList({
  notices,
  surveyId,
  busy,
  onAction,
}: {
  notices: OperatorNotice[];
  surveyId: string;
  busy?: boolean;
  onAction?: (notice: OperatorNotice) => void;
}) {
  if (notices.length === 0) return null;
  return (
    <ul className="space-y-2">
      {notices.map((n) => (
        <li
          key={n.id}
          role="alert"
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            n.tone === "error"
              ? "border-red-300 bg-red-50 text-red-900"
              : "border-amber-300 bg-amber-50 text-amber-950"
          }`}
        >
          <span>{n.text}</span>
          {n.action === "ver_resultados" && (
            <Link
              href={`/relevamientos/${surveyId}/resultados`}
              className="shrink-0 rounded-lg border border-current px-3 py-1.5 text-xs font-semibold"
            >
              Ver mapa
            </Link>
          )}
          {n.action && n.action !== "ver_resultados" && onAction && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onAction(n)}
              className="shrink-0 rounded-lg border border-current bg-white px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
            >
              {n.action === "reintentar"
                ? "Reintentar"
                : n.action === "usar_desfase_sugerido"
                  ? "Usar el desfase sugerido y volver a procesar"
                  : n.action === "ajustar_desfase"
                    ? "Ajustar desfase"
                    : "Ver detalles"}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Progreso único, estado en palabras simples y resultado al terminar. */
export function OperatorProgressPanel({
  surveyId,
  progress,
  notices,
  jobs,
  derivatives,
  labeledRequested,
  busy,
  onRequestLabeled,
  onNoticeAction,
  onCancel,
  onEditSteps,
}: {
  surveyId: string;
  progress: OperatorProgress;
  notices: OperatorNotice[];
  jobs: ProcessingJobRow[];
  derivatives: VideoDerivativeSummary[];
  labeledRequested: boolean;
  busy: boolean;
  onRequestLabeled: () => void;
  onNoticeAction: (notice: OperatorNotice) => void;
  onCancel: () => void;
  onEditSteps: () => void;
}) {
  const { stage, pct } = progress;
  const isDone = stage === "listo";
  const isRunning = stage === "subido" || stage === "preparando" || stage === "analizando";
  const eta = formatEta(progress.etaSeconds);
  const currentIdx = OPERATOR_STAGE_STEPS.findIndex((s) => s.stage === stage);

  const runIds = new Set(progress.currentRuns.map((r) => r.id));
  const labeledReady = derivatives.filter(
    (d) => runIds.has(d.run_id) && d.derivative_type === "labeled_1080p_h264",
  );
  const labeledPending =
    labeledRequested ||
    jobs.some(
      (j) =>
        runIds.has(j.run_id) &&
        j.job_type === "render_labeled_video" &&
        (j.status === "queued" || j.status === "running"),
    );

  const n = progress.detections;

  return (
    <section
      data-testid="operator-progress"
      className="space-y-5 rounded-2xl border border-[#DFDBD2] bg-white p-6 shadow-sm"
    >
      {isDone ? (
        <div className="space-y-4">
          <h2 className="text-xl font-semibold text-[#162328]">
            {n === 0
              ? "Listo: no se detectaron deterioros en este recorrido."
              : `Listo: ${n} ${n === 1 ? "deterioro" : "deterioros"} para revisar`}
          </h2>
          <Link
            href={`/relevamientos/${surveyId}/resultados`}
            className="inline-block rounded-xl bg-[#0F3D4C] px-8 py-3.5 text-base font-semibold text-white shadow-sm hover:bg-[#0B2E39]"
          >
            Ver resultados
          </Link>
        </div>
      ) : (
        <div>
          <h2 className="text-lg font-semibold text-[#162328]">
            {stage === "error"
              ? "El análisis tuvo un problema"
              : stage === "cancelado"
                ? "El análisis se canceló"
                : "Analizando el recorrido"}
          </h2>
          {isRunning && (
            <p className="mt-1 text-sm text-[#526066]">
              Podés cerrar esta página: el análisis sigue solo y el resultado aparece acá.
            </p>
          )}
        </div>
      )}

      {(isRunning || isDone) && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold text-[#162328]">{pct} %</span>
            {isRunning && eta && <span className="text-[#526066]">{eta}</span>}
          </div>
          <div
            role="progressbar"
            aria-label="Avance del análisis"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            className="h-3 w-full overflow-hidden rounded-full bg-[#E3DFD6]"
          >
            <div
              className={`h-full transition-all ${isDone ? "bg-emerald-600" : "bg-[#0F3D4C]"}`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <ol className="grid grid-cols-4 gap-2 text-center text-xs">
            {OPERATOR_STAGE_STEPS.map((s, idx) => (
              <li
                key={s.stage}
                aria-current={idx === currentIdx ? "step" : undefined}
                className={`rounded-full px-2 py-1 font-medium ${
                  idx === currentIdx
                    ? "bg-[#0F3D4C] text-white"
                    : idx < currentIdx
                      ? "bg-emerald-100 text-emerald-900"
                      : "bg-[#EFECE4] text-[#7A878C]"
                }`}
              >
                {s.label}
              </li>
            ))}
          </ol>
        </div>
      )}

      <NoticeList
        notices={notices}
        surveyId={surveyId}
        busy={busy}
        onAction={onNoticeAction}
      />

      {isDone && (
        <div className="rounded-xl border border-[#E3DFD6] bg-[#FAF9F6] px-4 py-3 text-sm">
          {labeledReady.length > 0 ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-emerald-900">El video rotulado está listo.</span>
              {labeledReady.map((d) =>
                d.signed_url ? (
                  <a
                    key={d.id}
                    href={d.signed_url}
                    download={`rotulado-${d.run_id.slice(0, 8)}.mp4`}
                    className="rounded-lg bg-[#0F3D4C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0B2E39]"
                  >
                    Descargar video rotulado
                  </a>
                ) : null,
              )}
            </div>
          ) : labeledPending ? (
            <p className="text-[#162328]">
              Generando el video rotulado con la progresiva en pantalla. Te avisamos acá cuando esté listo.
            </p>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[#526066]">
                ¿Necesitás una copia del video con la progresiva escrita en pantalla?
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={onRequestLabeled}
                className="rounded-lg border border-[#0F3D4C] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F3D4C] hover:bg-[#0F3D4C]/5 disabled:opacity-50"
              >
                Generar video rotulado
              </button>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EAE6DC] pt-3 text-xs">
        <button
          type="button"
          onClick={onEditSteps}
          className="font-medium text-[#0F3D4C] hover:underline"
        >
          Revisar archivos y mojones
        </button>
        {isRunning && (
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="font-medium text-red-700 hover:underline disabled:opacity-50"
          >
            Cancelar análisis
          </button>
        )}
      </div>
    </section>
  );
}
