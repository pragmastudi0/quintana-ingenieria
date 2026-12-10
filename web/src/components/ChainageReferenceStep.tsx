"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import {
  formatChainageKmPlusM,
  formatMmssSeconds,
  parseGpxText,
  parseMmssSeconds,
  previewChainageCalibration,
  type BrowserGpsPoint,
  type ChainageDirection,
  type MilestoneMethod,
  type ReferenceMilestoneDraft,
} from "@/lib/chainage";
import { loadMapLibre } from "@/lib/maplibre";
import { createClient } from "@/lib/supabase/client";
import {
  buildMilestoneSnapshotPath,
  MILESTONE_SNAPSHOT_UPLOAD_OPTIONS,
} from "@/lib/upload-rows";

export interface CalibrationMilestoneRow {
  id: string;
  slot: "A" | "B";
  km: number;
  method: MilestoneMethod;
  video_time_seconds: number | null;
  ahead_offset_meters: number;
  track_distance_m: number | null;
  snapshot_storage_path: string | null;
  snapshot_sha256: string | null;
}

export interface CalibrationVersionRow {
  id: string;
  version: number;
  is_active: boolean;
  direction: ChainageDirection;
  calibration_mode: "single_milestone" | "two_milestones";
  correction_factor: number;
  gps_time_offset_seconds: number;
  suggested_offset_seconds: number | null;
  sync_assumed_start: boolean;
  warnings: string[];
  route_comparison?: {
    has_route_milestones?: boolean;
    max_diff_m?: number | null;
    exceeds_threshold?: boolean;
    threshold_m?: number;
  } | null;
  created_at: string;
  milestones: CalibrationMilestoneRow[];
}

interface MilestoneFormState {
  kmInput: string;
  method: MilestoneMethod;
  mmssInput: string;
  aheadInput: string;
  latInput: string;
  lonInput: string;
  snapshotDataUrl: string | null;
  snapshotSha256: string | null;
  snapshotStoragePath: string | null;
}

function emptyMilestoneForm(existing?: CalibrationMilestoneRow): MilestoneFormState {
  return {
    kmInput: existing ? String(existing.km) : "",
    method: existing?.method ?? "video_time",
    mmssInput:
      existing && existing.video_time_seconds !== null
        ? formatMmssSeconds(existing.video_time_seconds)
        : "",
    aheadInput: existing ? String(existing.ahead_offset_meters ?? 0) : "0",
    latInput: "",
    lonInput: "",
    snapshotDataUrl: null,
    snapshotSha256: existing?.snapshot_sha256 ?? null,
    snapshotStoragePath: existing?.snapshot_storage_path ?? null,
  };
}

function parseOptionalNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(",", ".");
  if (!cleaned) return null;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function toMilestoneDraft(
  slot: "A" | "B",
  state: MilestoneFormState,
): ReferenceMilestoneDraft {
  return {
    slot,
    km: parseOptionalNumber(state.kmInput),
    method: state.method,
    videoTimeSeconds: parseMmssSeconds(state.mmssInput),
    aheadOffsetMeters: parseOptionalNumber(state.aheadInput) ?? 0,
    lat: parseOptionalNumber(state.latInput),
    lon: parseOptionalNumber(state.lonInput),
    snapshotDataUrl: state.snapshotDataUrl,
    snapshotSha256: state.snapshotSha256,
    snapshotStoragePath: state.snapshotStoragePath,
  };
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const parts = dataUrl.split(",");
  if (parts.length !== 2) return null;
  const byteStr = atob(parts[1]);
  const arr = new Uint8Array(byteStr.length);
  for (let i = 0; i < byteStr.length; i += 1) {
    arr[i] = byteStr.charCodeAt(i);
  }
  return new Blob([arr], { type: "image/jpeg" });
}

async function computeBlobSha256(blob: Blob): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

interface CoordPickerMapProps {
  points: BrowserGpsPoint[];
  activeSlot: "A" | "B";
  milestoneACoords: { lat: number; lon: number } | null;
  milestoneBCoords: { lat: number; lon: number } | null;
  onPick: (slot: "A" | "B", lat: number, lon: number) => void;
}

function MilestoneCoordPickerMap({
  points,
  activeSlot,
  milestoneACoords,
  milestoneBCoords,
  onPick,
}: CoordPickerMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const activeSlotRef = useRef(activeSlot);
  const onPickRef = useRef(onPick);
  activeSlotRef.current = activeSlot;
  onPickRef.current = onPick;

  useEffect(() => {
    if (!containerRef.current) return;
    let cancelled = false;
    let mapInstance: MapLibreMap | null = null;

    async function init() {
      const maplibregl = await loadMapLibre();
      if (cancelled || !containerRef.current) return;
      const center: [number, number] =
        points.length > 0
          ? [points[0].lon, points[0].lat]
          : [-64.1888, -31.4201];

      const map = new maplibregl.Map({
        container: containerRef.current,
        style:
          process.env.NEXT_PUBLIC_MAP_STYLE_URL ||
          "https://tiles.openfreemap.org/styles/liberty",
        center,
        zoom: 13,
      });
      mapInstance = map;
      mapRef.current = map;

      map.on("load", () => {
        if (cancelled) return;
        if (points.length >= 2) {
          map.addSource("ref-gpx-track", {
            type: "geojson",
            data: {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: points.map((p) => [p.lon, p.lat]),
              },
              properties: {},
            },
          });
          map.addLayer({
            id: "ref-gpx-line",
            type: "line",
            source: "ref-gpx-track",
            paint: {
              "line-color": "#0F3D4C",
              "line-width": 4,
              "line-opacity": 0.85,
            },
          });

          const bounds = new maplibregl.LngLatBounds();
          for (const p of points) bounds.extend([p.lon, p.lat]);
          map.fitBounds(bounds, { padding: 30, maxZoom: 15, duration: 0 });
        }

        map.addSource("ref-milestones", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: "ref-milestones-circles",
          type: "circle",
          source: "ref-milestones",
          paint: {
            "circle-radius": 8,
            "circle-color": ["get", "color"],
            "circle-stroke-width": 2,
            "circle-stroke-color": "#ffffff",
          },
        });
      });

      map.on("click", (e) => {
        onPickRef.current(
          activeSlotRef.current,
          Number(e.lngLat.lat.toFixed(6)),
          Number(e.lngLat.lng.toFixed(6)),
        );
      });
    }

    void init();
    return () => {
      cancelled = true;
      mapRef.current = null;
      mapInstance?.remove();
    };
  }, [points]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const src = map.getSource("ref-milestones") as
      | { setData: (data: unknown) => void }
      | undefined;
    if (!src) return;
    const features = [];
    if (milestoneACoords) {
      features.push({
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [milestoneACoords.lon, milestoneACoords.lat],
        },
        properties: { color: "#dc2626" },
      });
    }
    if (milestoneBCoords) {
      features.push({
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [milestoneBCoords.lon, milestoneBCoords.lat],
        },
        properties: { color: "#2563eb" },
      });
    }
    src.setData({ type: "FeatureCollection", features });
  }, [milestoneACoords, milestoneBCoords]);

  return (
    <div
      ref={containerRef}
      className="h-56 w-full rounded-lg border border-[#D8D3C8]"
      aria-label="Mapa para seleccionar coordenada del mojón"
    />
  );
}

interface ChainageReferenceStepProps {
  orgId: string;
  surveyId: string;
  surveyDirection: ChainageDirection;
  gpsOffsetSeconds: number;
  gpxText: string | null;
  videoUrl: string | null;
  videoFilename: string | null;
  videoRecordedAtMs: number | null;
  primaryVideoId: string | null;
  existingCalibrations?: CalibrationVersionRow[];
  onSaved?: () => Promise<void> | void;
  onApplySuggestedOffset?: (offsetSeconds: number) => void;
}

export function ChainageReferenceStep({
  orgId,
  surveyId,
  surveyDirection,
  gpsOffsetSeconds,
  gpxText,
  videoUrl,
  videoFilename,
  videoRecordedAtMs,
  primaryVideoId,
  existingCalibrations = [],
  onSaved,
  onApplySuggestedOffset,
}: ChainageReferenceStepProps) {
  const activeCal =
    existingCalibrations.find((c) => c.is_active) ?? existingCalibrations[0] ?? null;

  const [isOpen, setIsOpen] = useState<boolean>(Boolean(activeCal));
  const [direction, setDirection] = useState<ChainageDirection>(
    activeCal?.direction ?? surveyDirection,
  );
  const [enableB, setEnableB] = useState<boolean>(() =>
    Boolean(activeCal?.milestones.some((m) => m.slot === "B")),
  );
  const [formA, setFormA] = useState<MilestoneFormState>(() =>
    emptyMilestoneForm(activeCal?.milestones.find((m) => m.slot === "A")),
  );
  const [formB, setFormB] = useState<MilestoneFormState>(() =>
    emptyMilestoneForm(activeCal?.milestones.find((m) => m.slot === "B")),
  );
  const [localOffsetSeconds, setLocalOffsetSeconds] = useState<number>(gpsOffsetSeconds);
  const [coordMapOpen, setCoordMapOpen] = useState(false);
  const [coordSlotTarget, setCoordSlotTarget] = useState<"A" | "B">("A");
  const [videoTimeSec, setVideoTimeSec] = useState(0);
  const [snapshotNotice, setSnapshotNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setLocalOffsetSeconds(gpsOffsetSeconds);
  }, [gpsOffsetSeconds]);

  const gpxPoints = useMemo(() => {
    if (!gpxText) return [];
    return parseGpxText(gpxText);
  }, [gpxText]);

  const effectiveSyncAssumedStart = videoRecordedAtMs === null;
  const videoOriginTimestampMs = useMemo(() => {
    if (videoRecordedAtMs !== null) return videoRecordedAtMs;
    if (gpxPoints.length > 0) return gpxPoints[0].timestampMs;
    return null;
  }, [videoRecordedAtMs, gpxPoints]);

  const draftA = useMemo(() => toMilestoneDraft("A", formA), [formA]);
  const draftB = useMemo(
    () => (enableB ? toMilestoneDraft("B", formB) : null),
    [enableB, formB],
  );

  const hasEnoughA =
    draftA.km !== null &&
    ((draftA.method === "video_time" && draftA.videoTimeSeconds !== null) ||
      (draftA.method === "coordinate" &&
        draftA.lat !== null &&
        draftA.lon !== null));

  const preview = useMemo(() => {
    if (!hasEnoughA) return null;
    return previewChainageCalibration({
      points: gpxPoints,
      direction,
      milestoneA: draftA,
      milestoneB: draftB,
      videoOriginTimestampMs,
      gpsOffsetSeconds: localOffsetSeconds,
      syncAssumedStart: effectiveSyncAssumedStart,
    });
  }, [
    hasEnoughA,
    gpxPoints,
    direction,
    draftA,
    draftB,
    videoOriginTimestampMs,
    localOffsetSeconds,
    effectiveSyncAssumedStart,
  ]);

  function captureCurrentInstant(slot: "A" | "B") {
    setSnapshotNotice(null);
    const videoEl = videoRef.current;
    const currentSec = videoEl ? Number(videoEl.currentTime.toFixed(1)) : videoTimeSec;
    const formatted = formatMmssSeconds(currentSec);

    let dataUrl: string | null = null;
    if (videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
      try {
        const targetW = Math.min(960, videoEl.videoWidth);
        const targetH = Math.round((videoEl.videoHeight / videoEl.videoWidth) * targetW);
        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(videoEl, 0, 0, targetW, targetH);
          dataUrl = canvas.toDataURL("image/jpeg", 0.85);
        }
      } catch {
        setSnapshotNotice(
          "Instante registrado; no se pudo extraer vista previa del lienzo en este navegador.",
        );
      }
    }

    const patch: Partial<MilestoneFormState> = {
      method: "video_time",
      mmssInput: formatted,
      snapshotDataUrl: dataUrl,
    };
    if (slot === "A") {
      setFormA((prev) => ({ ...prev, ...patch }));
    } else {
      setFormB((prev) => ({ ...prev, ...patch }));
    }
  }

  async function handleSaveCalibration() {
    setSaveError(null);
    setSaveNotice(null);

    if (!hasEnoughA) {
      setSaveError("Completá el km y el instante (o coordenada) del Mojón A.");
      return;
    }
    if (preview?.error) {
      setSaveError(preview.error);
      return;
    }
    if (enableB && draftB && draftB.km === null) {
      setSaveError("Completá el km del Mojón B o desactivalo si usás solo 1 mojón.");
      return;
    }

    setIsSaving(true);
    try {
      const supabase = createClient();

      const uploadSnapshot = async (
        slot: "A" | "B",
        state: MilestoneFormState,
      ): Promise<{ path: string | null; sha256: string | null }> => {
        if (!state.snapshotDataUrl) {
          return {
            path: state.snapshotStoragePath,
            sha256: state.snapshotSha256,
          };
        }
        const blob = dataUrlToBlob(state.snapshotDataUrl);
        if (!blob) return { path: null, sha256: null };
        const sha = await computeBlobSha256(blob);
        const path = buildMilestoneSnapshotPath(orgId, surveyId, slot);
        const { error: upErr } = await supabase.storage
          .from("survey-frames")
          .upload(path, blob, MILESTONE_SNAPSHOT_UPLOAD_OPTIONS);
        if (upErr) {
          throw new Error(`No se pudo subir captura del mojón ${slot}: ${upErr.message}`);
        }
        return { path, sha256: sha };
      };

      const snapA = await uploadSnapshot("A", formA);
      const snapB =
        enableB && draftB ? await uploadSnapshot("B", formB) : { path: null, sha256: null };

      const milestonesPayload: Array<Record<string, unknown>> = [
        {
          slot: "A",
          km: draftA.km,
          method: draftA.method,
          video_time_seconds: draftA.method === "video_time" ? draftA.videoTimeSeconds : null,
          ahead_offset_meters: draftA.aheadOffsetMeters,
          lat: preview?.milestoneACoords?.lat ?? draftA.lat,
          lon: preview?.milestoneACoords?.lon ?? draftA.lon,
          track_distance_m: preview?.dAMeters ?? null,
          snapshot_storage_path: snapA.path,
          snapshot_sha256: snapA.sha256,
        },
      ];

      if (enableB && draftB && draftB.km !== null) {
        milestonesPayload.push({
          slot: "B",
          km: draftB.km,
          method: draftB.method,
          video_time_seconds:
            draftB.method === "video_time" ? draftB.videoTimeSeconds : null,
          ahead_offset_meters: draftB.aheadOffsetMeters,
          lat: preview?.milestoneBCoords?.lat ?? draftB.lat,
          lon: preview?.milestoneBCoords?.lon ?? draftB.lon,
          track_distance_m: preview?.dBMeters ?? null,
          snapshot_storage_path: snapB.path,
          snapshot_sha256: snapB.sha256,
        });
      }

      const { data: savedCal, error: rpcErr } = await supabase.rpc(
        "save_survey_chainage_calibration",
        {
          p_survey_id: surveyId,
          p_direction: direction,
          p_milestones: milestonesPayload,
          p_correction_factor: preview?.correctionFactor ?? 1.0,
          p_gps_time_offset_seconds: localOffsetSeconds,
          p_suggested_offset_seconds: preview?.suggestedOffsetSeconds ?? null,
          p_sync_assumed_start: effectiveSyncAssumedStart,
          p_factor_tolerance: 0.05,
          p_route_diff_threshold_m: 50.0,
          p_warnings: preview?.warnings ?? [],
          p_video_id: primaryVideoId,
          p_enqueue_recalculate: true,
        },
      );

      if (rpcErr) {
        setSaveError(`No se pudo guardar la calibración: ${rpcErr.message}`);
        return;
      }

      const versionLabel =
        savedCal && typeof savedCal === "object" && "version" in savedCal
          ? `v${(savedCal as { version: number }).version}`
          : "nueva versión";
      setSaveNotice(
        `Referencia de progresivas guardada (${versionLabel}). Las progresivas y fotogramas futuros usarán esta calibración.`,
      );
      if (onSaved) {
        await onSaved();
      }
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : "Error inesperado al guardar mojones.",
      );
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <section className="rounded-2xl border border-[#DFDBD2] bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
            Paso 2c · Referencia de progresivas (opcional)
          </p>
          <h3 className="mt-1 text-base font-semibold text-[#162328]">
            Mojones observados en el recorrido
          </h3>
          <p className="mt-1 text-xs text-[#526066]">
            Opcional: marcá 1 mojón (confianza C, factor 1) o 2 mojones (calcula
            factor <code>f</code> y confianza B entre ambos). Si lo dejás vacío,
            el procesamiento sigue como hasta ahora.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          className="rounded-lg border border-[#C9C4B8] bg-[#FAF9F6] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#EFECE4]"
        >
          {isOpen ? "Ocultar referencia" : activeCal ? `Editar mojones (v${activeCal.version})` : "Configurar mojones"}
        </button>
      </div>

      {activeCal && !isOpen && (
        <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 text-xs text-emerald-950">
          <strong>Calibración activa v{activeCal.version}:</strong>{" "}
          {activeCal.direction} ·{" "}
          {activeCal.calibration_mode === "two_milestones"
            ? `2 mojones (f = ${Number(activeCal.correction_factor).toFixed(4)}, confianza B entre mojones)`
            : "1 mojón (confianza C)"}
          {" · "}
          {activeCal.milestones
            .map((m) => `Mojón ${m.slot}: ${formatChainageKmPlusM(m.km)}`)
            .join(" / ")}
        </div>
      )}

      {activeCal?.route_comparison?.exceeds_threshold && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-950"
        >
          <strong>Diferencia con mojones de ruta:</strong> la diferencia máxima
          observada ({Number(activeCal.route_comparison.max_diff_m ?? 0).toFixed(1)} m)
          supera el umbral de {activeCal.route_comparison.threshold_m ?? 50} m respecto de los
          mojones oficiales cargados en la ruta. Para este relevamiento mandan los mojones
          de referencia del video.
        </div>
      )}

      {isOpen && (
        <div className="mt-5 space-y-5 border-t border-[#EAE6DC] pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E6E2D9] bg-[#FAF9F6] px-4 py-3 text-xs">
            <div>
              <span className="font-semibold text-[#162328]">
                Sincronización de horario:
              </span>{" "}
              {videoRecordedAtMs !== null ? (
                <span className="text-emerald-800">
                  Hora detectada en el video (
                  {new Date(videoRecordedAtMs).toISOString()}). Desfase actual:{" "}
                  {localOffsetSeconds} s.
                </span>
              ) : (
                <span className="text-amber-900">
                  El video no tiene hora de grabación embebida: se asume que video y
                  GPX arrancan juntos (confianza C), editable con el desfase manual (
                  {localOffsetSeconds} s).
                </span>
              )}
            </div>

            <label className="flex items-center gap-2 font-medium text-[#162328]">
              <span>Sentido:</span>
              <select
                aria-label="Sentido de progresivas"
                value={direction}
                onChange={(e) => setDirection(e.target.value as ChainageDirection)}
                className="rounded-lg border border-[#C9C4B8] bg-white px-2.5 py-1 text-xs"
              >
                <option value="ascendente">Ascendente (+km)</option>
                <option value="descendente">Descendente (-km)</option>
              </select>
            </label>
          </div>

          {videoUrl ? (
            <div className="space-y-2 rounded-xl border border-[#E3DFD6] bg-[#162328]/5 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#526066]">
                <span>
                  Reproductor para ubicar el cartel ({videoFilename ?? "video"} ·{" "}
                  <strong>{formatMmssSeconds(videoTimeSec)}</strong>)
                </span>
                <span className="text-[11px]">
                  Pausá frente al mojón y tocá &laquo;Usar este instante&raquo;.
                </span>
              </div>
              <video
                ref={videoRef}
                src={videoUrl}
                controls
                crossOrigin="anonymous"
                onTimeUpdate={(e) =>
                  setVideoTimeSec(Number(e.currentTarget.currentTime.toFixed(1)))
                }
                className="max-h-72 w-full rounded-lg bg-black"
              />
              {snapshotNotice && (
                <p className="text-[11px] text-amber-800">{snapshotNotice}</p>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-[#C9C4B8] bg-[#FAF9F6] px-4 py-3 text-xs text-[#526066]">
              Subí o seleccioná un video arriba para previsualizar fotogramas con el
              reproductor, o cargá manualmente el instante <code>mm:ss</code> o la
              coordenada del cartel.
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            {(["A", "B"] as const).map((slot) => {
              const isB = slot === "B";
              if (isB && !enableB) {
                return (
                  <div
                    key={slot}
                    className="flex flex-col justify-between rounded-xl border border-dashed border-[#C9C4B8] bg-[#FAF9F6] p-4"
                  >
                    <div>
                      <p className="text-sm font-semibold text-[#162328]">
                        Mojón B (opcional)
                      </p>
                      <p className="mt-1 text-xs text-[#526066]">
                        Agregar un segundo mojón calcula el factor de corrección{" "}
                        <code>f</code>, eleva la precisión entre A y B a{" "}
                        <strong>Confianza B</strong> y sugiere un desfase de reloj si
                        hace falta.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setEnableB(true)}
                      className="mt-4 self-start rounded-lg border border-[#0F3D4C] bg-white px-3 py-1.5 text-xs font-medium text-[#0F3D4C] hover:bg-[#0F3D4C]/5"
                    >
                      + Agregar mojón B (mejora la precisión)
                    </button>
                  </div>
                );
              }

              const state = slot === "A" ? formA : formB;
              const setState = slot === "A" ? setFormA : setFormB;
              const labelPrefix = `Mojón ${slot}`;

              return (
                <div
                  key={slot}
                  className="space-y-3 rounded-xl border border-[#DFDBD2] bg-[#FAF9F6] p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold text-[#162328]">
                      {labelPrefix} {isB ? "(segundo punto)" : "(referencia principal)"}
                    </h4>
                    {isB && (
                      <button
                        type="button"
                        onClick={() => setEnableB(false)}
                        className="text-xs text-[#526066] hover:text-red-700"
                      >
                        Quitar mojón B
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <label className="block">
                      <span className="font-medium text-[#162328]">
                        Km del mojón {slot}
                      </span>
                      <input
                        type="text"
                        aria-label={`${labelPrefix} km`}
                        placeholder="ej. 12.5"
                        value={state.kmInput}
                        onChange={(e) =>
                          setState((prev) => ({ ...prev, kmInput: e.target.value }))
                        }
                        className="mt-1 w-full rounded-lg border border-[#C9C4B8] bg-white px-2.5 py-1.5 text-xs"
                      />
                    </label>

                    <label className="block">
                      <span className="font-medium text-[#162328]">
                        Adelante del vehículo (m)
                      </span>
                      <input
                        type="number"
                        step="0.5"
                        aria-label={`${labelPrefix} metros adelante`}
                        value={state.aheadInput}
                        onChange={(e) =>
                          setState((prev) => ({
                            ...prev,
                            aheadInput: e.target.value,
                          }))
                        }
                        className="mt-1 w-full rounded-lg border border-[#C9C4B8] bg-white px-2.5 py-1.5 text-xs"
                      />
                    </label>
                  </div>

                  <div className="space-y-2 rounded-lg border border-[#E3DFD6] bg-white p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#0F3D4C]">
                        Instante en el video (mm:ss)
                      </span>
                      <span className="text-[11px] text-[#526066]">
                        Modo activo: {state.method === "video_time" ? "Por instante" : "Por coordenada"}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        aria-label={`${labelPrefix} instante`}
                        placeholder="ej. 01:24.5"
                        value={state.mmssInput}
                        onChange={(e) =>
                          setState((prev) => ({
                            ...prev,
                            method: "video_time",
                            mmssInput: e.target.value,
                          }))
                        }
                        className="w-32 rounded-lg border border-[#C9C4B8] px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => captureCurrentInstant(slot)}
                        className="rounded-lg bg-[#0F3D4C] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B2E39]"
                      >
                        Usar este instante
                      </button>
                    </div>
                    {state.snapshotDataUrl && (
                      <div className="mt-2 space-y-1">
                        <p className="text-[11px] text-[#526066]">
                          Confirmá visualmente el cartel en este fotograma:
                        </p>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={state.snapshotDataUrl}
                          alt={`Fotograma de referencia ${labelPrefix}`}
                          className="max-h-36 rounded border border-[#D8D3C8] object-contain"
                        />
                      </div>
                    )}
                  </div>

                  <details className="rounded-lg border border-[#E3DFD6] bg-white p-3 text-xs">
                    <summary className="cursor-pointer font-medium text-[#526066] hover:text-[#162328]">
                      Alternativa secundaria: ubicar mojón {slot} por coordenada
                    </summary>
                    <div className="mt-3 space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          aria-label={`${labelPrefix} latitud`}
                          placeholder="Latitud (ej. -31.4201)"
                          value={state.latInput}
                          onChange={(e) =>
                            setState((prev) => ({
                              ...prev,
                              method: "coordinate",
                              latInput: e.target.value,
                            }))
                          }
                          className="rounded border border-[#C9C4B8] px-2 py-1 text-xs"
                        />
                        <input
                          type="text"
                          aria-label={`${labelPrefix} longitud`}
                          placeholder="Longitud (ej. -64.1888)"
                          value={state.lonInput}
                          onChange={(e) =>
                            setState((prev) => ({
                              ...prev,
                              method: "coordinate",
                              lonInput: e.target.value,
                            }))
                          }
                          className="rounded border border-[#C9C4B8] px-2 py-1 text-xs"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setCoordSlotTarget(slot);
                          setCoordMapOpen(true);
                        }}
                        className="rounded border border-[#0F3D4C] px-2.5 py-1 text-[11px] font-medium text-[#0F3D4C] hover:bg-[#0F3D4C]/5"
                      >
                        Elegir con clic en el mapa (Mojón {slot})
                      </button>
                    </div>
                  </details>
                </div>
              );
            })}
          </div>

          {coordMapOpen && (
            <div className="space-y-2 rounded-xl border border-[#DFDBD2] bg-[#FAF9F6] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>
                  Hacé clic en el mapa para ubicar <strong>Mojón {coordSlotTarget}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setCoordMapOpen(false)}
                  className="text-xs font-medium text-[#0F3D4C] hover:underline"
                >
                  Cerrar mapa
                </button>
              </div>
              <MilestoneCoordPickerMap
                points={gpxPoints}
                activeSlot={coordSlotTarget}
                milestoneACoords={preview?.milestoneACoords ?? null}
                milestoneBCoords={preview?.milestoneBCoords ?? null}
                onPick={(slot, lat, lon) => {
                  const setter = slot === "A" ? setFormA : setFormB;
                  setter((prev) => ({
                    ...prev,
                    method: "coordinate",
                    latInput: String(lat),
                    lonInput: String(lon),
                  }));
                }}
              />
            </div>
          )}

          {preview && (
            <div className="space-y-2 rounded-xl border border-[#D8D3C8] bg-[#FAF9F6] p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-[#0F3D4C]">
                  Vista previa del cálculo:{" "}
                  {preview.mode === "two_milestones"
                    ? `Factor f = ${preview.correctionFactor.toFixed(4)} · Confianza B entre A y B (C extrapolado)`
                    : "1 mojón (f = 1.0000) · Confianza C"}
                </p>
                {preview.dAMeters !== null && (
                  <span className="text-[#526066]">
                    d(A) = {preview.dAMeters.toFixed(1)} m
                    {preview.dBMeters !== null
                      ? ` · d(B) = ${preview.dBMeters.toFixed(1)} m`
                      : ""}
                  </span>
                )}
              </div>

              {preview.error && (
                <p role="alert" className="font-medium text-red-700">
                  {preview.error}
                </p>
              )}

              {preview.warnings.length > 0 && (
                <ul className="list-disc space-y-1 pl-5 text-amber-900">
                  {preview.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}

              {preview.suggestedOffsetSeconds !== null && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950">
                  <span>
                    <strong>Sugerencia por mojones:</strong> aplicar un desfase de{" "}
                    <strong>{preview.suggestedOffsetSeconds} s</strong> acerca el
                    factor <code>f</code> a 1.000 (nunca se aplica automáticamente).
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const next = preview.suggestedOffsetSeconds as number;
                      setLocalOffsetSeconds(next);
                      onApplySuggestedOffset?.(next);
                    }}
                    className="rounded-lg border border-amber-700 bg-white px-2.5 py-1 text-xs font-medium text-amber-950 hover:bg-amber-100"
                  >
                    Aplicar desfase sugerido ({preview.suggestedOffsetSeconds} s)
                  </button>
                </div>
              )}
            </div>
          )}

          {saveError && (
            <p role="alert" className="rounded-lg bg-red-50 p-3 text-xs text-red-700">
              {saveError}
            </p>
          )}
          {saveNotice && (
            <p className="rounded-lg bg-emerald-50 p-3 text-xs text-emerald-800">
              {saveNotice}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[11px] text-[#526066]">
              Si cambiás los mojones después de procesar, se creará una nueva versión
              inmutable y se recalcularán las progresivas sin borrar observaciones.
            </p>
            <button
              type="button"
              disabled={isSaving || !hasEnoughA || Boolean(preview?.error)}
              onClick={() => void handleSaveCalibration()}
              className="rounded-lg bg-[#0F3D4C] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B2E39] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSaving ? "Guardando referencia..." : "Guardar referencia de progresivas"}
            </button>
          </div>

          {existingCalibrations.length > 0 && (
            <div className="border-t border-[#E6E2D9] pt-3 text-xs">
              <p className="font-semibold text-[#162328]">
                Historial de versiones de calibración ({existingCalibrations.length})
              </p>
              <ul className="mt-2 space-y-1.5 text-[#526066]">
                {existingCalibrations.map((cal) => (
                  <li
                    key={cal.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded bg-[#FAF9F6] px-3 py-1.5"
                  >
                    <span>
                      <strong>v{cal.version}</strong>{" "}
                      {cal.is_active ? "(activa)" : "(histórica)"} · {cal.direction} ·{" "}
                      f = {Number(cal.correction_factor).toFixed(4)} ·{" "}
                      {cal.milestones
                        .map((m) => `${m.slot}: ${formatChainageKmPlusM(m.km)}`)
                        .join(" / ")}
                    </span>
                    <span className="text-[11px]">
                      {new Date(cal.created_at).toLocaleString("es-AR")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
