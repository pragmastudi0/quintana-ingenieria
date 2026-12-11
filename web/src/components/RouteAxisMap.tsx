"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { loadMapLibre } from "@/lib/maplibre";
import type { GeoJsonLineString } from "@/lib/route-import";

export interface RouteMilestoneItem {
  id: string;
  km: number;
  label: string | null;
  lat: number;
  lon: number;
  axis_fraction: number | null;
}

interface RouteAxisMapProps {
  axisGeoJson: GeoJsonLineString | null;
  milestones: RouteMilestoneItem[];
}

const DEFAULT_MAP_STYLE = "https://tiles.openfreemap.org/styles/liberty";

export function RouteAxisMap({ axisGeoJson, milestones }: RouteAxisMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);

  const hasAxis = (axisGeoJson?.coordinates?.length ?? 0) >= 2;
  const hasAnyGeo = hasAxis || milestones.length > 0;

  useEffect(() => {
    if (!hasAnyGeo || !containerRef.current) return;

    let cancelled = false;
    let mapInstance: MapLibreMap | null = null;

    async function initMap() {
      const maplibregl = await loadMapLibre();
      if (cancelled || !containerRef.current) return;

      const styleUrl =
        process.env.NEXT_PUBLIC_MAP_STYLE_URL || DEFAULT_MAP_STYLE;
      const firstCoord: [number, number] = hasAxis
        ? axisGeoJson!.coordinates[0]
        : [milestones[0].lon, milestones[0].lat];

      const map = new maplibregl.Map({
        container: containerRef.current,
        style: styleUrl,
        center: firstCoord,
        zoom: 13,
      });
      mapInstance = map;
      mapRef.current = map;
      map.addControl(new maplibregl.NavigationControl(), "top-right");

      map.on("load", () => {
        if (cancelled) return;

        if (hasAxis && axisGeoJson) {
          map.addSource("route-axis", {
            type: "geojson",
            data: {
              type: "Feature",
              geometry: axisGeoJson,
              properties: {},
            },
          });
          map.addLayer({
            id: "route-axis-line",
            type: "line",
            source: "route-axis",
            paint: {
              "line-color": "#0F3D4C",
              "line-width": 4,
              "line-opacity": 0.85,
            },
          });
        }

        if (milestones.length > 0) {
          map.addSource("route-milestones", {
            type: "geojson",
            data: {
              type: "FeatureCollection",
              features: milestones.map((m) => ({
                type: "Feature",
                geometry: {
                  type: "Point",
                  coordinates: [m.lon, m.lat],
                },
                properties: {
                  label: `km ${Number(m.km).toFixed(1)}`,
                },
              })),
            },
          });

          map.addLayer({
            id: "route-milestones-circles",
            type: "circle",
            source: "route-milestones",
            paint: {
              "circle-radius": 7,
              "circle-color": "#D97706",
              "circle-stroke-width": 2,
              "circle-stroke-color": "#FFFFFF",
            },
          });

          map.addLayer({
            id: "route-milestones-labels",
            type: "symbol",
            source: "route-milestones",
            layout: {
              "text-field": ["get", "label"],
              "text-size": 11,
              "text-offset": [0, -1.3],
            },
            paint: {
              "text-color": "#162328",
              "text-halo-color": "#FFFFFF",
              "text-halo-width": 1.5,
            },
          });
        }

        const bounds = new maplibregl.LngLatBounds();
        let hasBounds = false;
        if (axisGeoJson) {
          for (const c of axisGeoJson.coordinates) {
            bounds.extend([c[0], c[1]]);
            hasBounds = true;
          }
        }
        for (const m of milestones) {
          bounds.extend([m.lon, m.lat]);
          hasBounds = true;
        }
        if (hasBounds) {
          map.fitBounds(bounds, { padding: 48, maxZoom: 15, duration: 0 });
        }
      });
    }

    void initMap();

    return () => {
      cancelled = true;
      mapInstance?.remove();
      mapRef.current = null;
    };
  }, [hasAnyGeo, hasAxis, axisGeoJson, milestones]);

  if (!hasAnyGeo) {
    return (
      <div className="flex h-64 items-center justify-center rounded-[var(--radius-lg)] border border-dashed border-line-strong bg-surface-muted p-6 text-center text-sm text-ink-muted">
        Todavía no hay eje geográfico ni mojones cargados para esta ruta. Importá
        un archivo GeoJSON, KML o GPX para habilitar la proyección lineal.
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="h-72 w-full overflow-hidden rounded-[var(--radius-lg)] border border-line"
    />
  );
}
