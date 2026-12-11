"use client";

import { useEffect, useMemo, useState } from "react";
import type { IndicatorClassOption } from "@/components/ObservationEvidenceCard";
import type { ObservationMapRow } from "@/lib/export";
import {
  DEFAULT_ZONE_MAX_GAP_M,
  explainTiers,
  isPending,
  kmBuckets,
  proposeZones,
  tierOf,
  type ConfidenceTiers,
  type ProposedZone,
  type TierKey,
} from "@/lib/review";
import { SEVERITY_LEVELS, type SeverityLevel } from "@/lib/severity";
import { GridReview } from "./GridReview";
import { KmStrip } from "./KmStrip";
import { QuickReview, type QuickDecision } from "./QuickReview";
import { ZoneReview } from "./ZoneReview";

type TabKey = TierKey | "zonas";

export interface ReviewPanelProps {
  observations: ObservationMapRow[];
  tiers: ConfidenceTiers;
  classes: IndicatorClassOption[];
  videoUrls: Record<string, string>;
  /** Admin o validador con la corrida en revisión pendiente. */
  canClose: boolean;
  onGridConfirm: (ids: string[], severity: SeverityLevel | null) => Promise<void>;
  onQuickDecide: (d: QuickDecision) => Promise<void>;
  onZoneDecide: (
    zone: ProposedZone,
    decision: "confirmado" | "rechazado",
    representativeIds: string[],
    maxGapM: number,
    severity: SeverityLevel | null,
  ) => Promise<void>;
  onCloseReview: () => Promise<void>;
  onOpenObservation: (id: string) => void;
  signFrames: (paths: string[]) => Promise<Record<string, string>>;
  selectedKm?: number | null;
  onSelectedKmChange?: (km: number | null) => void;
  /** Controles de severidad (se suman en la tanda de severidad visual). */
  gridFooterExtra?: React.ReactNode;
  renderQuickExtra?: (item: ObservationMapRow) => React.ReactNode;
  renderZoneExtra?: (zone: ProposedZone) => React.ReactNode;
  /**
   * «run» (por defecto): un solo análisis. «multi»: bandeja global con relevamientos de
   * distintas rutas; sin Zonas, franja de km ni cierre, que solo tienen sentido en uno.
   */
  scope?: "run" | "multi";
}

const TAB_LABELS: Record<TabKey, string> = { alta: "Alta", media: "Media", baja: "Baja", zonas: "Zonas" };
const MAX_SIGNED = 150;

export function ReviewPanel(props: ReviewPanelProps) {
  const { observations, tiers, classes, videoUrls, signFrames } = props;
  const single = (props.scope ?? "run") === "run";
  const canClose = props.canClose && single;
  const [tab, setTab] = useState<TabKey>("alta");
  const [internalKm, setInternalKm] = useState<number | null>(null);
  const selectedKm = props.selectedKm !== undefined ? props.selectedKm : internalKm;
  const setSelectedKm = (km: number | null) => {
    if (props.onSelectedKmChange) props.onSelectedKmChange(km);
    else setInternalKm(km);
  };
  const [maxGapM, setMaxGapM] = useState(DEFAULT_ZONE_MAX_GAP_M);
  const [setAside, setSetAside] = useState<Set<string>>(() => new Set());
  const [showSetAside, setShowSetAside] = useState(false);
  const [gridRound, setGridRound] = useState(0);
  const [confirmingClose, setConfirmingClose] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [frameUrls, setFrameUrls] = useState<Record<string, string>>({});
  const [gridSeverity, setGridSeverity] = useState<SeverityLevel | "">("");
  const [zoneSeverity, setZoneSeverity] = useState<SeverityLevel | "">("");

  const scoped = useMemo(
    () =>
      selectedKm === null
        ? observations
        : observations.filter(
            (o) => o.chainage_km !== null && Math.floor(Number(o.chainage_km) + 1e-9) === selectedKm,
          ),
    [observations, selectedKm],
  );
  const pending = useMemo(
    () =>
      scoped
        .filter(isPending)
        .sort((a, b) => (a.chainage_km ?? Infinity) - (b.chainage_km ?? Infinity) || a.timestamp_ms - b.timestamp_ms),
    [scoped],
  );
  const trays = useMemo(() => {
    const out: Record<TierKey, ObservationMapRow[]> = { alta: [], media: [], baja: [] };
    for (const o of pending) out[tierOf(o.confidence, tiers)].push(o);
    return out;
  }, [pending, tiers]);
  const zones = useMemo(() => proposeZones(pending, maxGapM), [pending, maxGapM]);
  const buckets = useMemo(() => kmBuckets(observations), [observations]);
  const allPending = observations.filter(isPending).length;

  const gridItems = trays.alta.filter((o) => !setAside.has(o.id));
  const setAsideItems = trays.alta.filter((o) => setAside.has(o.id));

  const visible: ObservationMapRow[] = useMemo(() => {
    if (tab === "alta") return showSetAside ? setAsideItems : gridItems;
    if (tab === "zonas") return pending.filter((o) => zones.some((z) => z.observationIds.includes(o.id)));
    return trays[tab];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, showSetAside, pending, zones, trays, setAside]);

  useEffect(() => {
    const missing = Array.from(new Set(visible.slice(0, MAX_SIGNED).map((o) => o.frame_storage_path))).filter(
      (p) => p && !frameUrls[p],
    );
    if (missing.length === 0) return;
    let cancelled = false;
    signFrames(missing)
      .then((urls) => {
        if (!cancelled && urls) setFrameUrls((prev) => ({ ...prev, ...urls }));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [visible, frameUrls, signFrames]);

  async function handleGridConfirm(ids: string[]) {
    const unmarked = gridItems.filter((o) => !ids.includes(o.id)).map((o) => o.id);
    await props.onGridConfirm(ids, gridSeverity || null);
    setSetAside((prev) => new Set([...prev, ...unmarked]));
    setGridRound((r) => r + 1);
  }

  async function handleClose() {
    setClosing(true);
    setCloseError(null);
    try {
      await props.onCloseReview();
      setConfirmingClose(false);
    } catch (err) {
      setCloseError(err instanceof Error ? err.message : "No se pudo cerrar la revisión.");
    } finally {
      setClosing(false);
    }
  }

  function severitySelect(label: string, value: SeverityLevel | "", onChange: (v: SeverityLevel | "") => void) {
    return (
      <label className="flex items-center gap-2 text-xs text-ink-muted">
        {label}
        <select
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value as SeverityLevel | "")}
          className="rounded-[var(--radius-md)] border border-line-strong bg-surface px-2 py-1 text-xs text-ink"
        >
          <option value="">Sin asignar</option>
          {SEVERITY_LEVELS.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
    );
  }

  const tabCount = (k: TabKey) => (k === "zonas" ? zones.length : trays[k].length);

  return (
    <section data-testid="review-panel" className="space-y-4 rounded-[var(--radius-lg)] border border-line bg-surface p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">Revisión de deterioros</h2>
          <p className="text-xs text-ink-muted">
            {allPending === 0
              ? "No queda nada sin revisar."
              : `Quedan ${allPending} sin revisar. Empezá por «Alta»: casi siempre son correctos.`}
          </p>
        </div>
        {canClose && allPending > 0 && !confirmingClose && (
          <button
            type="button"
            onClick={() => setConfirmingClose(true)}
            className="rounded-[var(--radius-md)] border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-muted"
          >
            Cerrar revisión
          </button>
        )}
      </div>

      {confirmingClose && (
        <div role="alertdialog" aria-label="Cerrar la revisión" className="space-y-2 rounded-[var(--radius-lg)] border border-warn/30 bg-warn-soft p-4 text-sm text-warn">
          <p className="font-semibold">{`${allPending} detecciones sin revisar pasarán a «No revisado».`}</p>
          <p className="text-xs">
            «No revisado» no es «descartado»: queda registrado con tu nombre y la hora, y esas detecciones no entran en el
            informe ni en el dataset. El procesamiento pasa a «Terminado». Si después querés, todavía podés validarlas de a una.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={closing}
              onClick={() => void handleClose()}
              className="rounded-[var(--radius-md)] bg-primary px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              Sí, cerrar la revisión
            </button>
            <button
              type="button"
              disabled={closing}
              onClick={() => setConfirmingClose(false)}
              className="rounded-[var(--radius-md)] border border-line-strong bg-surface px-3 py-1.5 text-xs"
            >
              Cancelar
            </button>
          </div>
          {closeError && (
            <p role="alert" className="text-xs text-danger">
              {closeError}
            </p>
          )}
        </div>
      )}

      {single && <KmStrip buckets={buckets} selectedKm={selectedKm} onSelect={setSelectedKm} />}
      {selectedKm !== null && (
        <p className="text-xs font-medium text-primary">Mostrando solo el km {selectedKm}.</p>
      )}

      <div role="tablist" aria-label="Bandejas" className="flex flex-wrap gap-2">
        {((single ? ["alta", "media", "baja", "zonas"] : ["alta", "media", "baja"]) as TabKey[]).map((k) => (
          <button
            key={k}
            role="tab"
            type="button"
            aria-selected={tab === k}
            onClick={() => {
              setTab(k);
              setShowSetAside(false);
            }}
            className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${
              tab === k ? "bg-primary text-white" : "bg-surface-muted text-ink hover:bg-line"
            }`}
          >
            {TAB_LABELS[k]} <span className="ml-1 rounded-full bg-surface/20 px-1.5 text-xs">{tabCount(k)}</span>
            <span className="sr-only"> pendientes</span>
          </button>
        ))}
      </div>

      <details className="text-xs text-ink-muted">
        <summary className="cursor-pointer select-none font-medium text-primary">¿Cómo se calcularon las bandejas?</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {explainTiers(tiers).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </details>

      <div role="tabpanel">
        {tab === "alta" &&
          (showSetAside ? (
            <div className="space-y-2">
              <button type="button" onClick={() => setShowSetAside(false)} className="text-xs text-primary underline">
                ← Volver a la grilla
              </button>
              <QuickReview
                key={`aside-${selectedKm}`}
                items={setAsideItems}
                frameUrls={frameUrls}
                videoUrls={videoUrls}
                classes={classes}
                onDecide={props.onQuickDecide}
                renderExtra={props.renderQuickExtra}
              />
            </div>
          ) : (
            <div className="space-y-3">
              {setAsideItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowSetAside(true)}
                  className="rounded-[var(--radius-md)] border border-warn/30 bg-warn-soft px-3 py-1.5 text-xs font-medium text-warn"
                >
                  {`Revisar de a una las ${setAsideItems.length} desmarcadas`}
                </button>
              )}
              {gridItems.length === 0 ? (
                <p className="text-sm text-ink-muted">No quedan pendientes en esta bandeja.</p>
              ) : (
                <GridReview
                  key={`grid-${gridRound}-${selectedKm}`}
                  items={gridItems}
                  frameUrls={frameUrls}
                  onConfirm={handleGridConfirm}
                  onOpen={props.onOpenObservation}
                  footerExtra={
                    <>
                      {severitySelect("Severidad para las marcadas", gridSeverity, setGridSeverity)}
                      {props.gridFooterExtra}
                    </>
                  }
                />
              )}
            </div>
          ))}
        {(tab === "media" || tab === "baja") && (
          <QuickReview
            key={`${tab}-${selectedKm}`}
            items={trays[tab]}
            frameUrls={frameUrls}
            videoUrls={videoUrls}
            classes={classes}
            onDecide={props.onQuickDecide}
            renderExtra={props.renderQuickExtra}
          />
        )}
        {tab === "zonas" && (
          <ZoneReview
            zones={zones}
            observations={pending}
            frameUrls={frameUrls}
            maxGapM={maxGapM}
            onMaxGapChange={setMaxGapM}
            onDecide={(zone, decision, reps) =>
              props.onZoneDecide(zone, decision, reps, maxGapM, decision === "rechazado" ? null : zoneSeverity || null)
            }
            renderExtra={(zone) => (
              <>
                {severitySelect("Severidad para la zona", zoneSeverity, setZoneSeverity)}
                {props.renderZoneExtra?.(zone)}
              </>
            )}
          />
        )}
      </div>
    </section>
  );
}
