"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { BeforeAfterComparator } from "@/components/BeforeAfterComparator";
import {
  PRODUCT_LIMITATIONS_TEXT,
  SIMULATED_RESULT_BANNER,
  formatPaintMethodLabel,
} from "@/lib/domain";
import {
  buildTimelineMatrix,
  cellKey,
  compareTwoDates,
  type RouteTimelinePayload,
  type TimelineCell,
} from "@/lib/timeline";
import { MARKING_TYPE_LABELS } from "@/lib/warranties";
import { INDEX_CATEGORY_LABELS } from "@/lib/condition-index";

interface RouteTimelineWorkspaceProps {
  routeId: string;
  payload: RouteTimelinePayload;
  /** Medidas estimadas por observación (largo de fisuras para m/100 m). */
  measuresById?: Record<string, { largo_m?: number | null }>;
}

const HEALTH_BG: Record<string, string> = {
  sin_datos: "bg-surface-muted text-ink-muted border-line",
  bueno: "bg-ok-soft text-ok border-ok/30",
  atencion: "bg-warn-soft text-warn border-warn/30",
  critico: "bg-danger-soft text-danger border-danger/30",
};

export function RouteTimelineWorkspace({
  routeId,
  payload,
  measuresById,
}: RouteTimelineWorkspaceProps) {
  const router = useRouter();
  const matrix = useMemo(() => buildTimelineMatrix(payload, measuresById ?? {}), [payload, measuresById]);
  const surveys = matrix.surveys;

  const [selectedCell, setSelectedCell] = useState<TimelineCell | null>(null);
  const [surveyAId, setSurveyAId] = useState<string>(surveys[0]?.id ?? "");
  const [surveyBId, setSurveyBId] = useState<string>(
    surveys[surveys.length - 1]?.id ?? "",
  );
  const [chosenChainageKm, setChosenChainageKm] = useState<number>(
    matrix.segmentKmStarts[0] ?? 0,
  );

  const comparison = useMemo(() => {
    if (!surveyAId || !surveyBId) return [];
    return compareTwoDates(matrix, surveyAId, surveyBId);
  }, [matrix, surveyAId, surveyBId]);

  const correlatedSet = useMemo(() => {
    const s = new Set<number>();
    for (const row of comparison) {
      if (row.substrateCorrelation) s.add(row.segmentKmStart);
    }
    return s;
  }, [comparison]);

  const hasAnySimulated =
    surveys.some((s) => s.is_simulated) ||
    Object.values(matrix.cells).some((c) => c.hasSimulated);

  const paintMethodLabels = useMemo(() => {
    const labels = new Set<string>();
    for (const p of payload.paint_segments) {
      labels.add(formatPaintMethodLabel(p.model_name, p.is_simulated));
    }
    return Array.from(labels);
  }, [payload.paint_segments]);

  return (
    <div className="space-y-6">
      <div className="rounded-[var(--radius-lg)] border border-line bg-surface px-4 py-3 text-xs text-ink">
        <strong>Límites técnicos:</strong> {PRODUCT_LIMITATIONS_TEXT} El estado
        de la pintura corresponde siempre a <strong>continuidad visible estimada</strong>
        {paintMethodLabels.length > 0
          ? ` (${paintMethodLabels.join(" · ")})`
          : ""}
        .
      </div>

      {hasAnySimulated && (
        <div className="rounded-[var(--radius-lg)] border border-warn/30 bg-warn-soft px-4 py-3 text-xs font-semibold text-warn">
          {SIMULATED_RESULT_BANNER}
        </div>
      )}

      <section className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-lg)] border border-line bg-surface p-5">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-ink">Sentido:</span>
          {(["ascendente", "descendente"] as const).map((dir) => (
            <button
              key={dir}
              type="button"
              onClick={() =>
                router.push(`/rutas/${routeId}?tab=evolucion&sentido=${dir}`)
              }
              className={`rounded-[var(--radius-md)] px-3 py-1.5 capitalize font-medium ${
                payload.direction === dir
                  ? "bg-primary text-white"
                  : "border border-line-strong text-ink hover:bg-surface-muted"
              }`}
            >
              {dir}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="rounded border border-ok/30 bg-ok-soft px-2 py-0.5 text-ok">
            Bueno
          </span>
          <span className="rounded border border-warn/30 bg-warn-soft px-2 py-0.5 text-warn">
            Atención
          </span>
          <span className="rounded border border-danger/30 bg-danger-soft px-2 py-0.5 text-danger">
            Crítico (soporte + pintura)
          </span>
        </div>
      </section>

      {surveys.length === 0 ? (
        <div className="rounded-[var(--radius-lg)] border border-line bg-surface p-6 text-sm text-ink-muted">
          Todavía no hay relevamientos procesados en sentido {payload.direction}{" "}
          para esta ruta.
        </div>
      ) : matrix.segmentKmStarts.length === 0 ? (
        <div className="rounded-[var(--radius-lg)] border border-line bg-surface p-6 text-sm text-ink-muted">
          Hay {surveys.length} relevamiento(s), pero todavía no hay segmentos
          con progresivas asignadas (verificá que exista GPS o eje geográfico).
        </div>
      ) : (
        <>
          <section className="rounded-[var(--radius-lg)] border border-line bg-surface p-6 space-y-4">
            <h2 className="text-base font-semibold text-ink">
              Perfil lineal (tramos de {matrix.segmentLengthM} m × fechas)
            </h2>
            <p className="text-xs text-ink-muted">
              Hacé clic en una celda para abrir el detalle del tramo y
              posicionar el comparador antes/después en esa progresiva.
            </p>

            <div className="overflow-x-auto">
              <table className="w-full border-separate border-spacing-1 text-[11px]">
                <thead>
                  <tr>
                    <th className="py-1 pr-3 text-left font-semibold text-ink-muted whitespace-nowrap">
                      Fecha
                    </th>
                    {matrix.segmentKmStarts.map((km) => (
                      <th
                        key={km}
                        className="px-2 py-1 text-center font-mono text-ink-muted whitespace-nowrap"
                      >
                        {km.toFixed(1)}
                        {correlatedSet.has(km) && (
                          <span
                            title="Pintura empeoró y hay deterioro de pavimento"
                            className="ml-1 text-danger"
                          >
                            !
                          </span>
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {surveys.map((survey) => (
                    <tr key={survey.id}>
                      <td className="py-1 pr-3 font-medium text-ink whitespace-nowrap">
                        {survey.survey_date}
                      </td>
                      {matrix.segmentKmStarts.map((km) => {
                        const cell = matrix.cells[cellKey(survey.id, km)];
                        const isSelected =
                          selectedCell?.surveyId === survey.id &&
                          selectedCell?.segmentKmStart === km;
                        return (
                          <td key={km} className="p-0">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedCell(cell);
                                setChosenChainageKm(km);
                              }}
                              className={`w-full min-w-[68px] rounded border px-2 py-1.5 text-center transition ${
                                HEALTH_BG[cell.healthState]
                              } ${isSelected ? "ring-2 ring-primary" : ""}`}
                            >
                              <div className="font-semibold">
                                {cell.activeObservations} det.
                              </div>
                              <div>
                                {cell.paintContinuityAvg !== null
                                  ? `${cell.paintContinuityAvg.toFixed(0)}%`
                                  : "—"}
                              </div>
                              {cell.conditionIndex && (
                                <div
                                  className={`mt-0.5 rounded px-1 font-semibold ${
                                    cell.conditionIndex.category === "bueno"
                                      ? "bg-ok text-white"
                                      : cell.conditionIndex.category === "regular"
                                        ? "bg-warn text-white"
                                        : "bg-danger text-white"
                                  }`}
                                >
                                  Índice {Math.round(cell.conditionIndex.index)}
                                </div>
                              )}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selectedCell && (
              <div className="rounded-[var(--radius-lg)] border border-line bg-surface-muted p-4 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-ink">
                    Tramo km {selectedCell.segmentKmStart.toFixed(3)} →{" "}
                    {selectedCell.segmentKmEnd.toFixed(3)} · Fecha{" "}
                    {selectedCell.surveyDate}
                  </p>
                  {selectedCell.hasSimulated && (
                    <span className="rounded bg-warn-soft px-2 py-0.5 font-semibold text-warn">
                      Resultado simulado
                    </span>
                  )}
                </div>
                <p className="text-ink">
                  <strong>Pavimento:</strong> {selectedCell.activeObservations}{" "}
                  observación(es) activas ({selectedCell.validatedObservations}{" "}
                  validadas). Desglose:{" "}
                  {Object.entries(selectedCell.byClass)
                    .filter(([, cnt]) => Number(cnt) > 0)
                    .map(([cls, cnt]) => `${cls}: ${cnt}`)
                    .join(", ") || "sin deterioros activos"}
                  .
                </p>
                <p className="text-ink">
                  <strong>
                    {selectedCell.conditionIndex
                      ? `Índice de condición: ${String(selectedCell.conditionIndex.index).replace(".", ",")} · ${INDEX_CATEGORY_LABELS[selectedCell.conditionIndex.category]}${selectedCell.conditionIndex.partial ? " (parcial)" : ""}`
                      : "Índice de condición: sin observaciones validadas"}
                  </strong>
                  {selectedCell.conditionIndex?.crackMetersPer100m != null && (
                    <span>
                      {" "}
                      · {selectedCell.conditionIndex.crackMetersPer100m.toFixed(1).replace(".", ",")} m de fisura cada 100 m (estimado)
                    </span>
                  )}
                </p>
                <p className="text-[11px] text-ink-muted">
                  0 a 100 (100 = sin deterioros). Se calcula con solo observaciones validadas: cada una descuenta
                  según clase × severidad asignada × extensión (pesos en config/indice-condicion.json).
                  «Parcial»: hay observaciones sin severidad asignada (cuentan como baja).
                </p>
                <p className="text-ink">
                  <strong>Pintura (continuidad visible estimada):</strong>{" "}
                  {selectedCell.paintContinuityAvg !== null
                    ? `${selectedCell.paintContinuityAvg.toFixed(1)}% promedio`
                    : "sin métricas"}{" "}
                  {Object.entries(selectedCell.paintByType).length > 0 &&
                    `(${Object.entries(selectedCell.paintByType)
                      .map(([k, v]) => `${MARKING_TYPE_LABELS[k] ?? k}: ${v?.toFixed(1)}%`)
                      .join(", ")})`}
                </p>
              </div>
            )}
          </section>

          <section className="rounded-[var(--radius-lg)] border border-line bg-surface p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-ink">
                  Evolución entre dos fechas y cruce soporte ↔ pintura
                </h2>
                <p className="text-xs text-ink-muted">
                  Se destacan los tramos donde cayó la continuidad visible
                  estimada de la pintura y existe deterioro del pavimento en el
                  mismo tramo.
                </p>
              </div>
              <div className="flex gap-2 text-xs">
                <select
                  value={surveyAId}
                  onChange={(e) => setSurveyAId(e.target.value)}
                  className="rounded-[var(--radius-md)] border border-line-strong px-3 py-1.5"
                >
                  {surveys.map((s) => (
                    <option key={s.id} value={s.id}>
                      Antes: {s.survey_date}
                    </option>
                  ))}
                </select>
                <select
                  value={surveyBId}
                  onChange={(e) => setSurveyBId(e.target.value)}
                  className="rounded-[var(--radius-md)] border border-line-strong px-3 py-1.5"
                >
                  {surveys.map((s) => (
                    <option key={s.id} value={s.id}>
                      Después: {s.survey_date}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-line text-ink-muted">
                  <tr>
                    <th className="py-2 pr-3">Tramo (km)</th>
                    <th className="py-2 pr-3">Nuevas / Persisten / Desap.</th>
                    <th className="py-2 pr-3">Pintura Antes → Después</th>
                    <th className="py-2 pr-3">Variación</th>
                    <th className="py-2">Cruce soporte + pintura</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {comparison.map((row) => (
                    <tr
                      key={row.segmentKmStart}
                      className={row.substrateCorrelation ? "bg-danger-soft/70" : ""}
                    >
                      <td className="py-2 pr-3 font-mono font-medium text-ink">
                        {row.segmentKmStart.toFixed(3)} –{" "}
                        {row.segmentKmEnd.toFixed(3)}
                      </td>
                      <td className="py-2 pr-3 text-ink">
                        +{row.newCount} / ={row.persistingCount} / -
                        {row.disappearedCount}
                      </td>
                      <td className="py-2 pr-3 font-mono text-ink">
                        {row.paintContinuityA !== null
                          ? `${row.paintContinuityA.toFixed(1)}%`
                          : "—"}{" "}
                        →{" "}
                        {row.paintContinuityB !== null
                          ? `${row.paintContinuityB.toFixed(1)}%`
                          : "—"}
                      </td>
                      <td className="py-2 pr-3 font-mono">
                        {row.paintDeltaPct !== null
                          ? `${row.paintDeltaPct > 0 ? "+" : ""}${row.paintDeltaPct.toFixed(1)} pp`
                          : "—"}
                      </td>
                      <td className="py-2">
                        {row.substrateCorrelation ? (
                          <span className="inline-block rounded-full bg-danger-soft px-2.5 py-0.5 text-[11px] font-semibold text-danger">
                            Pintura empeoró + deterioro de pavimento
                          </span>
                        ) : (
                          <span className="text-ink-muted">Sin cruce crítico</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <BeforeAfterComparator
            surveys={surveys}
            initialSurveyAId={surveyAId}
            initialSurveyBId={surveyBId}
            initialChainageKm={chosenChainageKm}
          />
        </>
      )}
    </div>
  );
}
