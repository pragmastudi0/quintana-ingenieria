"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import type { CalibrationVersionRow } from "@/components/ChainageReferenceStep";
import { CLASS_COLORS } from "@/components/ResultsMap";
import {
  evaluateChainageFromPoints,
  formatChainageKmPlusM,
  formatMmssSeconds,
  parseGpxText,
  sampleTrackAtTime,
  type BrowserGpsPoint,
  type ChainageDirection,
} from "@/lib/chainage";
import type { ObservationMapRow, TrackLineGeoJson } from "@/lib/export";
import { loadMapLibre } from "@/lib/maplibre";

export interface IntegerKmMarker {
  km: number;
  timeSeconds: number;
}

export function computeIntegerKmMarkers(params: {
  points: BrowserGpsPoint[];
  durationSeconds: number;
  originMs: number | null;
  gpsOffsetSeconds: number;
  direction: ChainageDirection;
  kmA: number | null;
  dAMeters: number | null;
  dBMeters: number | null;
  correctionFactor: number;
  mode: "single_milestone" | "two_milestones";
  syncAssumedStart: boolean;
}): IntegerKmMarker[] {
  if (
    params.points.length < 2 ||
    params.originMs === null ||
    params.kmA === null ||
    params.dAMeters === null ||
    params.durationSeconds <= 0
  ) {
    return [];
  }

  const markers: IntegerKmMarker[] = [];
  const seenKms = new Set<number>();
  const stepSec = 1;
  let prevTime: number | null = null;
  let prevKm: number | null = null;

  for (let t = 0; t <= params.durationSeconds; t += stepSec) {
    const targetMs = params.originMs + (t + params.gpsOffsetSeconds) * 1000;
    const res = evaluateChainageFromPoints({
      points: params.points,
      targetTimestampMs: targetMs,
      direction: params.direction,
      kmA: params.kmA,
      dAMeters: params.dAMeters,
      dBMeters: params.dBMeters,
      correctionFactor: params.correctionFactor,
      mode: params.mode,
      syncAssumedStart: params.syncAssumedStart,
    });

    if (res.chainageKm === null) {
      prevTime = null;
      prevKm = null;
      continue;
    }

    if (prevTime !== null && prevKm !== null && Math.abs(res.chainageKm - prevKm) > 1e-6) {
      const lo = Math.min(prevKm, res.chainageKm);
      const hi = Math.max(prevKm, res.chainageKm);
      const firstInt = Math.ceil(lo);
      const lastInt = Math.floor(hi);
      for (let k = firstInt; k <= lastInt; k += 1) {
        if (seenKms.has(k)) continue;
        const frac = (k - prevKm) / (res.chainageKm - prevKm);
        if (frac >= 0 && frac <= 1) {
          seenKms.add(k);
          markers.push({
            km: k,
            timeSeconds: Number((prevTime + frac * (t - prevTime)).toFixed(2)),
          });
        }
      }
    }

    prevTime = t;
    prevKm = res.chainageKm;
  }

  return markers;
}

interface VideoOverlayPlayerProps {
  videoUrl: string | null;
  isDerivativeVideo?: boolean;
  routeLabel: string;
  direction: ChainageDirection;
  durationSeconds: number | null;
  gpxText: string | null;
  gpsOffsetSeconds: number;
  videoRecordedAtMs?: number | null;
  activeCalibration: CalibrationVersionRow | null;
  observations: ObservationMapRow[];
  trackGeoJson: TrackLineGeoJson | null;
  selectedObservationId: string | null;
  onSelectObservation?: (observationId: string) => void;
}

const DEFAULT_MAP_STYLE = "https://tiles.openfreemap.org/styles/liberty";

export function VideoOverlayPlayer({
  videoUrl,
  isDerivativeVideo = false,
  routeLabel,
  direction,
  durationSeconds,
  gpxText,
  gpsOffsetSeconds,
  videoRecordedAtMs = null,
  activeCalibration,
  observations,
  trackGeoJson,
  selectedObservationId,
  onSelectObservation,
}: VideoOverlayPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const minimapContainerRef = useRef<HTMLDivElement | null>(null);
  const minimapRef = useRef<MapLibreMap | null>(null);

  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [detectedDuration, setDetectedDuration] = useState<number>(
    durationSeconds ?? 0,
  );

  useEffect(() => {
    if (durationSeconds && durationSeconds > 0) {
      setDetectedDuration(durationSeconds);
    }
  }, [durationSeconds]);

  const gpxPoints = useMemo(() => {
    if (!gpxText) return [];
    return parseGpxText(gpxText);
  }, [gpxText]);

  const effectiveDirection = activeCalibration?.direction ?? direction;
  const effectiveOffset =
    activeCalibration?.gps_time_offset_seconds ?? gpsOffsetSeconds;
  const syncAssumedStart =
    activeCalibration?.sync_assumed_start ?? videoRecordedAtMs === null;

  const originMs = useMemo(() => {
    if (videoRecordedAtMs !== null) return videoRecordedAtMs;
    if (gpxPoints.length > 0) return gpxPoints[0].timestampMs;
    return null;
  }, [videoRecordedAtMs, gpxPoints]);

  const milestoneA = useMemo(
    () => activeCalibration?.milestones.find((m) => m.slot === "A") ?? null,
    [activeCalibration],
  );
  const milestoneB = useMemo(
    () => activeCalibration?.milestones.find((m) => m.slot === "B") ?? null,
    [activeCalibration],
  );

  const effectiveDuration = useMemo(() => {
    if (detectedDuration > 0) return detectedDuration;
    const maxObsSec = observations.reduce(
      (max, o) => Math.max(max, o.timestamp_ms / 1000),
      0,
    );
    if (maxObsSec > 0) return Math.ceil(maxObsSec + 5);
    if (gpxPoints.length >= 2) {
      return Math.max(
        1,
        Math.round(
          (gpxPoints[gpxPoints.length - 1].timestampMs -
            gpxPoints[0].timestampMs) /
            1000,
        ),
      );
    }
    return 0;
  }, [detectedDuration, observations, gpxPoints]);

  const liveOverlay = useMemo(() => {
    if (gpxPoints.length < 2 || originMs === null) {
      return {
        hasGps: false,
        chainageKm: null as number | null,
        confidenceLabel: "Sin posición GPS",
        lat: null as number | null,
        lon: null as number | null,
        isoTime: null as string | null,
      };
    }

    const targetMs = originMs + (currentTimeSec + effectiveOffset) * 1000;
    const isoTime = new Date(targetMs).toLocaleString("es-AR");

    if (milestoneA && milestoneA.track_distance_m !== null) {
      const evaluated = evaluateChainageFromPoints({
        points: gpxPoints,
        targetTimestampMs: targetMs,
        direction: effectiveDirection,
        kmA: Number(milestoneA.km),
        dAMeters: Number(milestoneA.track_distance_m),
        dBMeters:
          milestoneB && milestoneB.track_distance_m !== null
            ? Number(milestoneB.track_distance_m)
            : null,
        correctionFactor: Number(activeCalibration?.correction_factor ?? 1),
        mode: activeCalibration?.calibration_mode ?? "single_milestone",
        syncAssumedStart,
      });

      if (evaluated.chainageKm === null) {
        return {
          hasGps: false,
          chainageKm: null,
          confidenceLabel: "Sin posición GPS",
          lat: null,
          lon: null,
          isoTime,
        };
      }

      const confText =
        evaluated.confidence === "B"
          ? "Confianza B"
          : syncAssumedStart
            ? "Confianza C · sincronización supuesta"
            : activeCalibration?.calibration_mode === "two_milestones"
              ? "Confianza C · extrapolada"
              : "Confianza C";

      return {
        hasGps: true,
        chainageKm: evaluated.chainageKm,
        confidenceLabel: confText,
        lat: evaluated.lat,
        lon: evaluated.lon,
        isoTime,
      };
    }

    const sampled = sampleTrackAtTime(gpxPoints, targetMs);
    if (!sampled) {
      return {
        hasGps: false,
        chainageKm: null,
        confidenceLabel: "Sin posición GPS",
        lat: null,
        lon: null,
        isoTime,
      };
    }

    return {
      hasGps: true,
      chainageKm: Number((sampled.cumDistM / 1000).toFixed(3)),
      confidenceLabel: "Confianza C · distancia desde inicio",
      lat: sampled.lat,
      lon: sampled.lon,
      isoTime,
    };
  }, [
    gpxPoints,
    originMs,
    currentTimeSec,
    effectiveOffset,
    milestoneA,
    milestoneB,
    activeCalibration,
    effectiveDirection,
    syncAssumedStart,
  ]);

  const kmMarkers = useMemo(() => {
    if (!milestoneA || milestoneA.track_distance_m === null) return [];
    return computeIntegerKmMarkers({
      points: gpxPoints,
      durationSeconds: effectiveDuration,
      originMs,
      gpsOffsetSeconds: effectiveOffset,
      direction: effectiveDirection,
      kmA: Number(milestoneA.km),
      dAMeters: Number(milestoneA.track_distance_m),
      dBMeters:
        milestoneB && milestoneB.track_distance_m !== null
          ? Number(milestoneB.track_distance_m)
          : null,
      correctionFactor: Number(activeCalibration?.correction_factor ?? 1),
      mode: activeCalibration?.calibration_mode ?? "single_milestone",
      syncAssumedStart,
    });
  }, [
    gpxPoints,
    effectiveDuration,
    originMs,
    effectiveOffset,
    effectiveDirection,
    milestoneA,
    milestoneB,
    activeCalibration,
    syncAssumedStart,
  ]);

  const milestonePins = useMemo(() => {
    if (!activeCalibration) return [];
    return activeCalibration.milestones
      .filter((m) => m.video_time_seconds !== null)
      .map((m) => ({
        slot: m.slot,
        km: Number(m.km),
        timeSeconds: Number(m.video_time_seconds),
      }));
  }, [activeCalibration]);

  function seekTo(seconds: number) {
    const safeSec = Math.max(
      0,
      effectiveDuration > 0 ? Math.min(effectiveDuration, seconds) : seconds,
    );
    setCurrentTimeSec(safeSec);
    if (videoRef.current) {
      videoRef.current.currentTime = safeSec;
    }
  }

  const hasTrackForMinimap =
    gpxPoints.length >= 2 || (trackGeoJson?.coordinates?.length ?? 0) >= 2;

  useEffect(() => {
    if (!hasTrackForMinimap || !minimapContainerRef.current) return;

    let cancelled = false;
    let mapInstance: MapLibreMap | null = null;

    async function initMinimap() {
      const maplibregl = await loadMapLibre();
      if (cancelled || !minimapContainerRef.current) return;

      const coords: Array<[number, number]> =
        trackGeoJson && trackGeoJson.coordinates.length >= 2
          ? (trackGeoJson.coordinates as Array<[number, number]>)
          : gpxPoints.map((p) => [p.lon, p.lat]);

      const center = coords[0] ?? [-64.1888, -31.4201];
      const map = new maplibregl.Map({
        container: minimapContainerRef.current,
        style: process.env.NEXT_PUBLIC_MAP_STYLE_URL || DEFAULT_MAP_STYLE,
        center,
        zoom: 14,
      });
      mapInstance = map;
      minimapRef.current = map;

      map.on("load", () => {
        if (cancelled) return;
        if (coords.length >= 2) {
          map.addSource("minimap-track", {
            type: "geojson",
            data: {
              type: "Feature",
              geometry: { type: "LineString", coordinates: coords },
              properties: {},
            },
          });
          map.addLayer({
            id: "minimap-track-line",
            type: "line",
            source: "minimap-track",
            paint: {
              "line-color": "#0F3D4C",
              "line-width": 3.5,
              "line-opacity": 0.8,
            },
          });

          const bounds = new maplibregl.LngLatBounds();
          for (const [lon, lat] of coords) bounds.extend([lon, lat]);
          map.fitBounds(bounds, { padding: 24, maxZoom: 15, duration: 0 });
        }

        const obsFeatures = observations
          .filter((o) => o.lat !== null && o.lon !== null)
          .map((o) => ({
            type: "Feature" as const,
            geometry: {
              type: "Point" as const,
              coordinates: [o.lon as number, o.lat as number],
            },
            properties: {
              id: o.id,
              color: CLASS_COLORS[o.effective_class_code] ?? "#475569",
            },
          }));

        map.addSource("minimap-observations", {
          type: "geojson",
          data: { type: "FeatureCollection", features: obsFeatures },
        });
        map.addLayer({
          id: "minimap-obs-dots",
          type: "circle",
          source: "minimap-observations",
          paint: {
            "circle-radius": 5,
            "circle-color": ["get", "color"],
            "circle-stroke-width": 1.5,
            "circle-stroke-color": "#ffffff",
          },
        });

        map.addSource("minimap-vehicle", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: "minimap-vehicle-dot",
          type: "circle",
          source: "minimap-vehicle",
          paint: {
            "circle-radius": 8,
            "circle-color": "#f97316",
            "circle-stroke-width": 2.5,
            "circle-stroke-color": "#ffffff",
          },
        });
      });
    }

    void initMinimap();
    return () => {
      cancelled = true;
      minimapRef.current = null;
      mapInstance?.remove();
    };
  }, [hasTrackForMinimap, trackGeoJson, gpxPoints, observations]);

  useEffect(() => {
    const map = minimapRef.current;
    if (!map) return;
    const src = map.getSource("minimap-vehicle") as
      | { setData: (data: unknown) => void }
      | undefined;
    if (!src) return;

    if (liveOverlay.lat !== null && liveOverlay.lon !== null) {
      src.setData({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Point",
              coordinates: [liveOverlay.lon, liveOverlay.lat],
            },
            properties: {},
          },
        ],
      });
    } else {
      src.setData({ type: "FeatureCollection", features: [] });
    }
  }, [liveOverlay.lat, liveOverlay.lon]);

  if (!videoUrl) return null;

  return (
    <section
      aria-label="Reproductor con superposición de progresiva"
      className="rounded-[var(--radius-lg)] border border-line bg-surface p-5 shadow-sm"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-primary">
            Reproductor sincronizado · Progresiva estimada y minimapa
          </p>
          <p className="text-xs text-ink-muted">
            {isDerivativeVideo
              ? "Reproduciendo copia derivada rotulada 1080p (original inmutable)."
              : "Reproduciendo video del relevamiento."}
          </p>
        </div>
        <span className="rounded-full border border-line-strong bg-surface-muted px-2.5 py-0.5 text-[11px] font-medium text-ink">
          {formatMmssSeconds(currentTimeSec)} /{" "}
          {effectiveDuration > 0 ? formatMmssSeconds(effectiveDuration) : "—"}
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-8">
          <div className="relative overflow-hidden rounded-[var(--radius-lg)] bg-black">
            <video
              ref={videoRef}
              src={videoUrl}
              controls
              onLoadedMetadata={(e) => {
                if (
                  Number.isFinite(e.currentTarget.duration) &&
                  e.currentTarget.duration > 0
                ) {
                  setDetectedDuration(e.currentTarget.duration);
                }
              }}
              onTimeUpdate={(e) => setCurrentTimeSec(e.currentTarget.currentTime)}
              className="aspect-video w-full bg-black object-contain"
            />

            <div
              data-testid="player-hud-overlay"
              className="pointer-events-none absolute left-3 top-3 max-w-[92%] rounded-[var(--radius-md)] bg-black/70 px-3 py-2 text-white shadow backdrop-blur-sm"
            >
              <p className="text-[11px] font-medium text-slate-200">
                {routeLabel} · <span className="capitalize">{effectiveDirection}</span>
              </p>
              <p className="text-base font-bold tracking-tight">
                {liveOverlay.hasGps
                  ? liveOverlay.chainageKm !== null
                    ? formatChainageKmPlusM(liveOverlay.chainageKm)
                    : "Posición GPS sin calibración"
                  : "Sin posición GPS"}
              </p>
              <p className="text-[11px] text-amber-200">
                {liveOverlay.confidenceLabel}
                {liveOverlay.isoTime ? ` · ${liveOverlay.isoTime}` : ""}
              </p>
            </div>
          </div>

          {/* Barra de tiempo interactiva con marcas */}
          {effectiveDuration > 0 && (
            <div className="space-y-2 rounded-[var(--radius-lg)] border border-line bg-surface-muted p-3">
              <div className="relative h-6 w-full">
                <input
                  type="range"
                  aria-label="Posición del video"
                  min={0}
                  max={effectiveDuration}
                  step={0.1}
                  value={Math.min(currentTimeSec, effectiveDuration)}
                  onChange={(e) => seekTo(Number(e.target.value))}
                  className="h-2 w-full cursor-pointer accent-primary"
                />

                {kmMarkers.map((m) => (
                  <button
                    key={`km-${m.km}`}
                    type="button"
                    title={`KM ${m.km} (${formatMmssSeconds(m.timeSeconds)})`}
                    aria-label={`Saltar a KM ${m.km}`}
                    onClick={() => seekTo(m.timeSeconds)}
                    style={{
                      left: `${Math.min(99, Math.max(1, (m.timeSeconds / effectiveDuration) * 100))}%`,
                    }}
                    className="absolute top-3.5 -translate-x-1/2 rounded bg-warn px-1 text-[9px] font-bold text-white hover:bg-warn"
                  >
                    K{m.km}
                  </button>
                ))}

                {milestonePins.map((pin) => (
                  <button
                    key={`pin-${pin.slot}`}
                    type="button"
                    title={`Mojón ${pin.slot} · km ${pin.km}`}
                    aria-label={`Saltar a Mojón ${pin.slot}`}
                    onClick={() => seekTo(pin.timeSeconds)}
                    style={{
                      left: `${Math.min(99, Math.max(1, (pin.timeSeconds / effectiveDuration) * 100))}%`,
                    }}
                    className="absolute top-3.5 -translate-x-1/2 rounded bg-indigo-600 px-1 text-[9px] font-bold text-white hover:bg-indigo-700"
                  >
                    M{pin.slot}
                  </button>
                ))}

                {observations.map((obs) => {
                  const tSec = obs.timestamp_ms / 1000;
                  const isSel = obs.id === selectedObservationId;
                  return (
                    <button
                      key={obs.id}
                      type="button"
                      title={`${obs.effective_class_label} (${formatMmssSeconds(tSec)})`}
                      aria-label={`Saltar a observación ${obs.effective_class_label}`}
                      onClick={() => {
                        seekTo(tSec);
                        onSelectObservation?.(obs.id);
                      }}
                      style={{
                        left: `${Math.min(99, Math.max(1, (tSec / effectiveDuration) * 100))}%`,
                        backgroundColor:
                          CLASS_COLORS[obs.effective_class_code] ?? "#475569",
                      }}
                      className={`absolute top-0 h-3 w-3 -translate-x-1/2 rounded-full border border-white ${
                        isSel ? "ring-2 ring-primary" : ""
                      }`}
                    />
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-2 text-[11px] text-ink-muted">
                <span className="font-medium text-ink">Marcas:</span>
                {kmMarkers.length === 0 &&
                  milestonePins.length === 0 &&
                  observations.length === 0 && <span>Sin marcas en la barra</span>}
                {milestonePins.map((pin) => (
                  <button
                    key={`chip-pin-${pin.slot}`}
                    type="button"
                    onClick={() => seekTo(pin.timeSeconds)}
                    className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-indigo-900 hover:bg-indigo-100"
                  >
                    Mojón {pin.slot} ({formatChainageKmPlusM(pin.km)})
                  </button>
                ))}
                {kmMarkers.slice(0, 10).map((m) => (
                  <button
                    key={`chip-km-${m.km}`}
                    type="button"
                    onClick={() => seekTo(m.timeSeconds)}
                    className="rounded border border-warn/30 bg-warn-soft px-2 py-0.5 text-warn hover:bg-warn-soft"
                  >
                    KM {m.km} ({formatMmssSeconds(m.timeSeconds)})
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-4">
          {hasTrackForMinimap ? (
            <div className="space-y-2">
              <div
                ref={minimapContainerRef}
                aria-label="Minimapa sincronizado con el video"
                className="h-72 w-full overflow-hidden rounded-[var(--radius-lg)] border border-line"
              />
              <p className="text-[11px] text-ink-muted">
                El marcador naranja sigue la posición interpolada del video sobre
                el GPX.
              </p>
            </div>
          ) : (
            <div className="flex h-72 items-center justify-center rounded-[var(--radius-lg)] border border-dashed border-line-strong bg-surface-muted p-4 text-center text-xs text-ink-muted">
              Sin posición GPS disponible para el minimapa.
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
