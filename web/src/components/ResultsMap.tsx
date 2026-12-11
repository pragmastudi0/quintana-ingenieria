"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { loadMapLibre } from "@/lib/maplibre";
import type { ObservationMapRow, TrackLineGeoJson } from "@/lib/export";
import { kmMarkerFeatures, type KmBucket } from "@/lib/review";

export const CLASS_COLORS: Record<string, string> = {
  fisura_longitudinal: "#2563eb",
  fisura_transversal: "#0891b2",
  piel_de_cocodrilo: "#d97706",
  bache: "#dc2626",
  parche: "#7c3aed",
  demarcacion_desgaste: "#16a34a",
};

interface ResultsMapProps {
  trackGeoJson: TrackLineGeoJson | null;
  observations: ObservationMapRow[];
  selectedId: string | null;
  onSelect: (observationId: string) => void;
  /** Revisión por kilómetro: un punto por km coloreado según los pendientes. */
  kmBuckets?: KmBucket[];
  selectedKm?: number | null;
  onSelectKm?: (km: number | null) => void;
}

const DEFAULT_MAP_STYLE = "https://tiles.openfreemap.org/styles/liberty";

export function ResultsMap({
  trackGeoJson,
  observations,
  selectedId,
  onSelect,
  kmBuckets = [],
  selectedKm = null,
  onSelectKm,
}: ResultsMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onSelectKmRef = useRef(onSelectKm);
  onSelectKmRef.current = onSelectKm;
  const kmDataRef = useRef(kmMarkerFeatures(kmBuckets, selectedKm));
  kmDataRef.current = kmMarkerFeatures(kmBuckets, selectedKm);

  const geoPoints = observations.filter(
    (o) => o.lat !== null && o.lon !== null,
  );
  const hasAnySpatialData =
    (trackGeoJson?.coordinates?.length ?? 0) >= 2 || geoPoints.length > 0;

  useEffect(() => {
    if (!hasAnySpatialData || !containerRef.current) return;

    let cancelled = false;
    let mapInstance: MapLibreMap | null = null;

    async function initMap() {
      const maplibregl = await loadMapLibre();
      if (cancelled || !containerRef.current) return;

      const styleUrl =
        process.env.NEXT_PUBLIC_MAP_STYLE_URL || DEFAULT_MAP_STYLE;

      const firstCoord: [number, number] =
        geoPoints.length > 0
          ? [geoPoints[0].lon as number, geoPoints[0].lat as number]
          : trackGeoJson && trackGeoJson.coordinates.length > 0
            ? [trackGeoJson.coordinates[0][0], trackGeoJson.coordinates[0][1]]
            : [-64.1888, -31.4201];

      const map = new maplibregl.Map({
        container: containerRef.current,
        style: styleUrl,
        center: firstCoord,
        zoom: 14,
      });
      mapInstance = map;
      mapRef.current = map;

      map.addControl(new maplibregl.NavigationControl(), "top-right");

      map.on("load", () => {
        if (cancelled) return;

        if (trackGeoJson && trackGeoJson.coordinates.length >= 2) {
          map.addSource("survey-track", {
            type: "geojson",
            data: {
              type: "Feature",
              geometry: trackGeoJson,
              properties: {},
            },
          });
          map.addLayer({
            id: "survey-track-line",
            type: "line",
            source: "survey-track",
            paint: {
              "line-color": "#0F3D4C",
              "line-width": 4,
              "line-opacity": 0.8,
            },
          });
        }

        const obsFeatures = geoPoints.map((obs) => ({
          type: "Feature" as const,
          geometry: {
            type: "Point" as const,
            coordinates: [obs.lon as number, obs.lat as number],
          },
          properties: {
            id: obs.id,
            color: CLASS_COLORS[obs.effective_class_code] ?? "#475569",
            isSelected: obs.id === selectedId ? 1 : 0,
          },
        }));

        map.addSource("observations", {
          type: "geojson",
          data: {
            type: "FeatureCollection",
            features: obsFeatures,
          },
        });

        map.addLayer({
          id: "observations-circles",
          type: "circle",
          source: "observations",
          paint: {
            "circle-radius": [
              "case",
              ["==", ["get", "isSelected"], 1],
              9,
              6,
            ],
            "circle-color": ["get", "color"],
            "circle-stroke-width": [
              "case",
              ["==", ["get", "isSelected"], 1],
              3,
              1.5,
            ],
            "circle-stroke-color": "#ffffff",
          },
        });

        map.on(
          "click",
          "observations-circles",
          (e: { features?: Array<{ properties?: Record<string, unknown> }> }) => {
            const feat = e.features?.[0];
            const obsId = feat?.properties?.id;
            if (typeof obsId === "string") {
              onSelectRef.current(obsId);
            }
          },
        );

        map.addSource("km-markers", { type: "geojson", data: kmDataRef.current });
        map.addLayer({
          id: "km-markers-circles",
          type: "circle",
          source: "km-markers",
          paint: {
            "circle-radius": ["case", ["==", ["get", "isSelected"], 1], 16, 12],
            "circle-color": ["get", "color"],
            "circle-opacity": 0.85,
            "circle-stroke-width": ["case", ["==", ["get", "isSelected"], 1], 4, 2],
            "circle-stroke-color": "#0F3D4C",
          },
        });
        map.addLayer({
          id: "km-markers-labels",
          type: "symbol",
          source: "km-markers",
          layout: {
            "text-field": ["get", "label"],
            "text-size": 11,
            "text-offset": [0, 1.8],
            "text-allow-overlap": true,
          },
          paint: { "text-color": "#162328", "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
        });
        map.on(
          "click",
          "km-markers-circles",
          (e: { features?: Array<{ properties?: Record<string, unknown> }> }) => {
            const km = Number(e.features?.[0]?.properties?.km);
            if (Number.isFinite(km)) onSelectKmRef.current?.(km);
          },
        );

        map.on("mouseenter", "observations-circles", () => {
          map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", "observations-circles", () => {
          map.getCanvas().style.cursor = "";
        });

        // Ajustar encuadre inicial al recorrido/puntos
        const allCoords: [number, number][] = [];
        if (trackGeoJson) {
          for (const c of trackGeoJson.coordinates) {
            if (c.length >= 2) allCoords.push([c[0], c[1]]);
          }
        }
        for (const p of geoPoints) {
          allCoords.push([p.lon as number, p.lat as number]);
        }
        if (allCoords.length >= 2) {
          const bounds = new maplibregl.LngLatBounds(allCoords[0], allCoords[0]);
          for (const c of allCoords.slice(1)) {
            bounds.extend(c);
          }
          map.fitBounds(bounds, { padding: 48, maxZoom: 16, duration: 0 });
        }
      });
    }

    void initMap();

    return () => {
      cancelled = true;
      if (mapInstance) {
        mapInstance.remove();
      }
      mapRef.current = null;
    };
    // Reinicializamos solo si cambia disponibilidad espacial del relevamiento
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasAnySpatialData, trackGeoJson]);

  // Pendientes por km (revisión por kilómetro)
  const kmKey = JSON.stringify(kmDataRef.current);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const source = map.getSource("km-markers") as { setData: (data: unknown) => void } | undefined;
    source?.setData(JSON.parse(kmKey));
  }, [kmKey]);

  // Actualizar puntos y selección sin reconstruir el mapa
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;

    const source = map.getSource("observations") as
      | { setData: (data: unknown) => void }
      | undefined;
    if (!source) return;

    const obsFeatures = geoPoints.map((obs) => ({
      type: "Feature" as const,
      geometry: {
        type: "Point" as const,
        coordinates: [obs.lon as number, obs.lat as number],
      },
      properties: {
        id: obs.id,
        color: CLASS_COLORS[obs.effective_class_code] ?? "#475569",
        isSelected: obs.id === selectedId ? 1 : 0,
      },
    }));

    source.setData({
      type: "FeatureCollection",
      features: obsFeatures,
    });

    if (selectedId) {
      const sel = geoPoints.find((o) => o.id === selectedId);
      if (sel && sel.lon !== null && sel.lat !== null) {
        map.easeTo({ center: [sel.lon, sel.lat], duration: 300 });
      }
    }
  }, [geoPoints, selectedId]);

  if (!hasAnySpatialData) {
    return (
      <div className="flex h-64 items-center justify-center rounded-[var(--radius-lg)] border border-dashed border-line-strong bg-surface-muted p-6 text-center text-sm text-ink-muted">
        Sin datos GPS en este relevamiento: visualización en modo galería y lista.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div
        ref={containerRef}
        data-testid="results-map-container"
        className="h-[380px] w-full overflow-hidden rounded-[var(--radius-lg)] border border-line bg-line"
      />
      <div className="flex flex-wrap gap-3 text-[11px] text-ink-muted">
        {[
          ["fisura_longitudinal", "Fisura longitudinal"],
          ["fisura_transversal", "Fisura transversal"],
          ["piel_de_cocodrilo", "Piel de cocodrilo"],
          ["bache", "Bache"],
          ["parche", "Parche (manual)"],
        ].map(([code, label]) => (
          <span key={code} className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: CLASS_COLORS[code] }}
            />
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}
