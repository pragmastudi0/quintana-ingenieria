"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { IndicatorClassOption } from "@/components/ObservationEvidenceCard";
import type { QuickDecision } from "@/components/review/QuickReview";
import { ReviewPanel } from "@/components/review/ReviewPanel";
import { EmptyState } from "@/components/ui/EmptyState";
import type { ObservationMapRow } from "@/lib/export";
import type { ConfidenceTiers, ProposedZone } from "@/lib/review";
import { createClient } from "@/lib/supabase/client";

export interface ReviewSurvey {
  id: string;
  /** Análisis en revisión de este relevamiento. */
  runId: string;
  routeId: string;
  routeLabel: string;
  date: string;
  direction: string;
}

const FIELD = "mt-1 block min-h-11 w-full rounded-[var(--radius-md)] border border-line-strong bg-surface px-3 text-sm text-ink";
const LABEL = "block text-xs font-medium text-ink-muted";

/**
 * Bandeja global de Revisión: todos los deterioros sin revisar de la empresa, con filtros
 * por ruta, relevamiento, progresiva, clase y confianza. Usa las mismas funciones de
 * validación que la ficha de cada relevamiento.
 */
export function GlobalReview({
  initialItems,
  surveys,
  classes,
  tiers,
  videoUrls,
  initialSurveyId = null,
}: {
  initialItems: ObservationMapRow[];
  surveys: ReviewSurvey[];
  classes: IndicatorClassOption[];
  tiers: ConfidenceTiers;
  videoUrls: Record<string, string>;
  initialSurveyId?: string | null;
}) {
  const router = useRouter();
  const [items, setItems] = useState(initialItems);
  const initialSurvey = surveys.find((s) => s.id === initialSurveyId) ?? null;
  const [routeId, setRouteId] = useState(initialSurvey?.routeId ?? "");
  const [surveyId, setSurveyId] = useState(initialSurvey?.id ?? "");
  const [kmFrom, setKmFrom] = useState("");
  const [kmTo, setKmTo] = useState("");
  const [classCode, setClassCode] = useState("");
  const [minConfidence, setMinConfidence] = useState(0);

  const routes = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of surveys) m.set(s.routeId, s.routeLabel);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], "es"));
  }, [surveys]);
  const surveyOptions = surveys.filter((s) => !routeId || s.routeId === routeId);
  const selectedSurvey = surveys.find((s) => s.id === surveyId) ?? null;
  const routeOfSurvey = useMemo(() => new Map(surveys.map((s) => [s.id, s.routeId])), [surveys]);

  const filtered = useMemo(() => {
    const from = kmFrom.trim() === "" ? null : Number(kmFrom.replace(",", "."));
    const to = kmTo.trim() === "" ? null : Number(kmTo.replace(",", "."));
    return items.filter((o) => {
      if (routeId && routeOfSurvey.get(o.survey_id) !== routeId) return false;
      if (surveyId && o.survey_id !== surveyId) return false;
      if (from !== null && !Number.isNaN(from) && (o.chainage_km === null || Number(o.chainage_km) < from)) return false;
      if (to !== null && !Number.isNaN(to) && (o.chainage_km === null || Number(o.chainage_km) > to)) return false;
      if (classCode && o.effective_class_code !== classCode) return false;
      if (Number(o.confidence) * 100 < minConfidence) return false;
      return true;
    });
  }, [items, routeId, surveyId, kmFrom, kmTo, classCode, minConfidence, routeOfSurvey]);

  const refresh = useCallback(async () => {
    const supabase = createClient();
    const { data } = await supabase
      .from("observations_map_view")
      .select("*")
      .in(
        "run_id",
        surveys.map((s) => s.runId),
      )
      .eq("validation_status", "detectado_por_ia");
    if (Array.isArray(data)) setItems(data as ObservationMapRow[]);
  }, [surveys]);

  async function rpcOrThrow(fn: string, args: Record<string, unknown>) {
    const { error } = await createClient().rpc(fn, args);
    if (error) throw new Error(error.message);
  }

  const signFrames = useCallback(async (paths: string[]) => {
    const { data } = await createClient().storage.from("survey-frames").createSignedUrls(paths, 900);
    const out: Record<string, string> = {};
    for (const item of data ?? []) if (item.path && item.signedUrl) out[item.path] = item.signedUrl;
    return out;
  }, []);

  if (initialItems.length === 0 && items.length === 0) {
    return (
      <EmptyState
        title="Estás al día"
        description="No hay deterioros para revisar. Cuando se procese un recorrido nuevo, aparecen acá."
        actionHref="/relevamientos"
        actionLabel="Ver relevamientos"
      />
    );
  }

  const n = filtered.length;
  return (
    <div className="space-y-5">
      <section aria-label="Filtros" className="grid grid-cols-2 gap-3 rounded-[var(--radius-lg)] border border-line bg-surface p-4 lg:grid-cols-6">
        <label className={`${LABEL} col-span-2`}>
          Ruta
          <select
            className={FIELD}
            value={routeId}
            onChange={(e) => {
              setRouteId(e.target.value);
              setSurveyId("");
            }}
          >
            <option value="">Todas las rutas</option>
            {routes.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className={`${LABEL} col-span-2`}>
          Relevamiento
          <select className={FIELD} value={surveyId} onChange={(e) => setSurveyId(e.target.value)}>
            <option value="">Todos los relevamientos</option>
            {surveyOptions.map((s) => (
              <option key={s.id} value={s.id}>
                {`${s.routeLabel} · ${s.date} · ${s.direction}`}
              </option>
            ))}
          </select>
        </label>
        <label className={LABEL}>
          Desde (km)
          <input className={`${FIELD} num`} inputMode="decimal" value={kmFrom} onChange={(e) => setKmFrom(e.target.value)} />
        </label>
        <label className={LABEL}>
          Hasta (km)
          <input className={`${FIELD} num`} inputMode="decimal" value={kmTo} onChange={(e) => setKmTo(e.target.value)} />
        </label>
        <label className={`${LABEL} col-span-2`}>
          Clase
          <select className={FIELD} value={classCode} onChange={(e) => setClassCode(e.target.value)}>
            <option value="">Todas las clases</option>
            {classes.map((c) => (
              <option key={c.code} value={c.code}>
                {c.label_es}
              </option>
            ))}
          </select>
        </label>
        <label className={`${LABEL} col-span-2`}>
          Confianza mínima: {minConfidence} %
          <input
            type="range"
            min={0}
            max={95}
            step={5}
            value={minConfidence}
            onChange={(e) => setMinConfidence(Number(e.target.value))}
            className="mt-3 block w-full accent-[var(--color-primary)]"
          />
        </label>
        <p role="status" className="col-span-2 self-end text-sm font-semibold text-ink">
          {`${n} ${n === 1 ? "deterioro" : "deterioros"} para revisar`}
        </p>
      </section>

      {!selectedSurvey && (
        <p className="text-sm text-ink-muted">
          Para marcar zonas o cerrar la revisión de un recorrido, elegí un relevamiento.
        </p>
      )}

      <ReviewPanel
        key={selectedSurvey?.id ?? "todos"}
        scope={selectedSurvey ? "run" : "multi"}
        observations={filtered}
        tiers={tiers}
        classes={classes}
        videoUrls={videoUrls}
        canClose={selectedSurvey !== null}
        onGridConfirm={async (ids, severity) => {
          await rpcOrThrow("confirm_observations_grid", { p_observation_ids: ids, p_validated_severity: severity });
          await refresh();
        }}
        onQuickDecide={async (d: QuickDecision) => {
          await rpcOrThrow("validate_observation", {
            p_observation_id: d.id,
            p_decision: d.decision,
            p_validated_class_code: d.classCode,
            p_validated_severity: d.severity ?? null,
            p_technical_note: null,
            p_method: "individual",
          });
          await refresh();
        }}
        onZoneDecide={async (zone: ProposedZone, decision, representativeIds, maxGapM, severity) => {
          if (!selectedSurvey) return;
          await rpcOrThrow("validate_zone", {
            p_run_id: selectedSurvey.runId,
            p_class_code: zone.classCode,
            p_observation_ids: zone.observationIds,
            p_representative_ids: representativeIds,
            p_decision: decision,
            p_validated_severity: severity,
            p_max_gap_m: maxGapM,
          });
          await refresh();
        }}
        onCloseReview={async () => {
          if (!selectedSurvey) return;
          await rpcOrThrow("close_run_review", { p_run_id: selectedSurvey.runId });
          await refresh();
        }}
        onOpenObservation={(id) => {
          const o = items.find((x) => x.id === id);
          if (o) router.push(`/relevamientos/${o.survey_id}?tab=deterioros`);
        }}
        signFrames={signFrames}
      />
    </div>
  );
}
