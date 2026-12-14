"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { parseRouteAxisFile, type GeoJsonLineString } from "@/lib/route-import";

export interface RouteCatalogItem {
  id: string;
  code: string;
  name: string;
  has_axis: boolean;
  off_route_threshold_m: number;
  milestones_count: number;
  surveys_count: number;
}

interface RoutesCatalogClientProps {
  orgId: string;
  routes: RouteCatalogItem[];
}

export function RoutesCatalogClient({ orgId, routes }: RoutesCatalogClientProps) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [thresholdM, setThresholdM] = useState("30");
  const [axisGeoJson, setAxisGeoJson] = useState<GeoJsonLineString | null>(null);
  const [axisFileName, setAxisFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleAxisFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) {
      setAxisGeoJson(null);
      setAxisFileName(null);
      return;
    }
    try {
      const content = await file.text();
      const parsed = parseRouteAxisFile(file.name, content);
      setAxisGeoJson(parsed);
      setAxisFileName(`${file.name} (${parsed.coordinates.length} vértices)`);
    } catch (err) {
      setAxisGeoJson(null);
      setAxisFileName(null);
      setError(err instanceof Error ? err.message : "No se pudo leer el archivo");
    }
  }

  async function handleCreateRoute(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!code.trim() || !name.trim()) {
      setError("Completá el código y el nombre de la ruta.");
      return;
    }
    const thresholdNum = Number(thresholdM);
    if (!Number.isFinite(thresholdNum) || thresholdNum <= 0) {
      setError("El umbral fuera de ruta debe ser mayor a 0 metros.");
      return;
    }

    setSubmitting(true);
    try {
      const supabase = createClient();
      const { data: inserted, error: insertError } = await supabase
        .from("routes")
        .insert({
          org_id: orgId,
          code: code.trim(),
          name: name.trim(),
          off_route_threshold_m: thresholdNum,
        })
        .select("id")
        .single();

      if (insertError || !inserted) {
        throw new Error(insertError?.message || "No se pudo crear la ruta");
      }

      if (axisGeoJson) {
        const { error: axisError } = await supabase.rpc("set_route_axis_geojson", {
          p_route_id: inserted.id,
          p_geojson: axisGeoJson,
          p_off_route_threshold_m: thresholdNum,
        });
        if (axisError) {
          throw new Error(axisError.message);
        }
      }

      setCode("");
      setName("");
      setAxisGeoJson(null);
      setAxisFileName(null);
      router.push(`/rutas/${inserted.id}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al crear la ruta");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleCreateRoute}
        className="space-y-4 rounded-[var(--radius-lg)] border border-line bg-surface p-6"
      >
        <h2 className="text-base font-semibold text-ink">
          Alta de ruta y eje geográfico
        </h2>

        {error && (
          <div className="rounded-[var(--radius-md)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
            {error}
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-3">
          <div>
            <label
              htmlFor="route-code"
              className="block text-xs font-medium text-ink"
            >
              Código de ruta *
            </label>
            <input
              id="route-code"
              type="text"
              required
              placeholder="Ej: RP 34"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            />
          </div>
          <div>
            <label
              htmlFor="route-name"
              className="block text-xs font-medium text-ink"
            >
              Nombre / Descripción *
            </label>
            <input
              id="route-name"
              type="text"
              required
              placeholder="Ej: Ruta Provincial 34 – Tramo Altas Cumbres"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            />
          </div>
          <div>
            <label
              htmlFor="route-threshold"
              className="block text-xs font-medium text-ink"
            >
              Umbral fuera de ruta (m)
            </label>
            <input
              id="route-threshold"
              type="number"
              min="1"
              step="1"
              value={thresholdM}
              onChange={(e) => setThresholdM(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="axis-file"
            className="block text-xs font-medium text-ink"
          >
            Eje de ruta opcional (GeoJSON, KML o GPX)
          </label>
          <input
            id="axis-file"
            type="file"
            accept=".geojson,.json,.kml,.gpx"
            onChange={handleAxisFileChange}
            className="mt-1 block w-full text-sm text-ink file:mr-4 file:rounded-[var(--radius-md)] file:border-0 file:bg-primary-soft file:px-4 file:py-2 file:text-xs file:font-semibold file:text-primary"
          />
          {axisFileName && (
            <p className="mt-1 text-xs text-ok">
              Eje listo para importar: {axisFileName}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="rounded-[var(--radius-md)] bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-strong disabled:opacity-50"
        >
          {submitting ? "Guardando ruta..." : "Crear ruta"}
        </button>
      </form>

      <section className="rounded-[var(--radius-lg)] border border-line bg-surface p-6">
        <h2 className="text-base font-semibold text-ink">
          Catálogo de rutas ({routes.length})
        </h2>

        {routes.length === 0 ? (
          <p className="mt-3 text-sm text-ink-muted">
            Todavía no hay rutas registradas en la organización.
          </p>
        ) : (
          <div className="mt-4 divide-y divide-line">
            {routes.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-4 py-3"
              >
                <div>
                  <p className="text-sm font-semibold text-ink">
                    {r.code} · {r.name}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-muted">
                    Eje: {r.has_axis ? "Cargado" : "Sin eje"} · Mojones:{" "}
                    {r.milestones_count} · Umbral fuera de ruta:{" "}
                    {r.off_route_threshold_m} m · Relevamientos: {r.surveys_count}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Link
                    href={`/rutas/${r.id}?tab=eje`}
                    className="rounded-[var(--radius-md)] border border-line-strong px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-muted"
                  >
                    Eje y mojones
                  </Link>
                  <Link
                    href={`/rutas/${r.id}?tab=evolucion`}
                    className="rounded-[var(--radius-md)] bg-primary px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-strong"
                  >
                    Evolución
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
