"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  parseMilestonesCsv,
  parseRouteAxisFile,
  type GeoJsonLineString,
} from "@/lib/route-import";
import { RouteAxisMap, type RouteMilestoneItem } from "@/components/RouteAxisMap";

interface RouteDetailClientProps {
  routeId: string;
  initialThresholdM: number;
  initialLengthKm: number | null;
  axisGeoJson: GeoJsonLineString | null;
  milestones: RouteMilestoneItem[];
}

export function RouteDetailClient({
  routeId,
  initialThresholdM,
  initialLengthKm,
  axisGeoJson,
  milestones,
}: RouteDetailClientProps) {
  const router = useRouter();
  const [thresholdM, setThresholdM] = useState(String(initialThresholdM));
  const [kmInput, setKmInput] = useState("");
  const [latInput, setLatInput] = useState("");
  const [lonInput, setLonInput] = useState("");
  const [labelInput, setLabelInput] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleAxisUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const content = await file.text();
      const parsed = parseRouteAxisFile(file.name, content);
      const supabase = createClient();
      const thresholdNum = Number(thresholdM);
      const { error } = await supabase.rpc("set_route_axis_geojson", {
        p_route_id: routeId,
        p_geojson: parsed,
        p_off_route_threshold_m:
          Number.isFinite(thresholdNum) && thresholdNum > 0 ? thresholdNum : 30,
      });
      if (error) throw new Error(error.message);
      setStatusMsg(
        `Eje actualizado (${parsed.coordinates.length} vértices) y fracciones de mojones recalculadas.`,
      );
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error importando eje");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveThreshold(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    const val = Number(thresholdM);
    if (!Number.isFinite(val) || val <= 0) {
      setErrorMsg("El umbral debe ser un número mayor a 0.");
      return;
    }
    setBusy(true);
    try {
      const supabase = createClient();
      const { error } = await supabase
        .from("routes")
        .update({ off_route_threshold_m: val })
        .eq("id", routeId);
      if (error) throw new Error(error.message);
      setStatusMsg(`Umbral fuera de ruta actualizado a ${val} m.`);
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error actualizando umbral");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddMilestone(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    const km = Number(kmInput);
    const lat = Number(latInput);
    const lon = Number(lonInput);
    if (!Number.isFinite(km) || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      setErrorMsg("Completá km, latitud y longitud válidos.");
      return;
    }
    setBusy(true);
    try {
      const supabase = createClient();
      const { error } = await supabase.rpc("upsert_route_milestone", {
        p_route_id: routeId,
        p_km: km,
        p_lon: lon,
        p_lat: lat,
        p_label: labelInput.trim() || null,
      });
      if (error) throw new Error(error.message);
      setKmInput("");
      setLatInput("");
      setLonInput("");
      setLabelInput("");
      setStatusMsg(`Mojón km ${km.toFixed(3)} guardado.`);
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error guardando mojón");
    } finally {
      setBusy(false);
    }
  }

  async function handleCsvMilestones(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const text = await file.text();
      const rows = parseMilestonesCsv(text);
      const supabase = createClient();
      for (const row of rows) {
        const { error } = await supabase.rpc("upsert_route_milestone", {
          p_route_id: routeId,
          p_km: row.km,
          p_lon: row.lon,
          p_lat: row.lat,
          p_label: row.label,
        });
        if (error) throw new Error(error.message);
      }
      setStatusMsg(`Se importaron ${rows.length} mojones desde CSV.`);
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error importando CSV");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteMilestone(id: string) {
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const supabase = createClient();
      const { error } = await supabase
        .from("route_milestones")
        .delete()
        .eq("id", id);
      if (error) throw new Error(error.message);
      setStatusMsg("Mojón eliminado.");
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "No se pudo eliminar el mojón");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div className="rounded-[var(--radius-lg)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
          {errorMsg}
        </div>
      )}
      {statusMsg && (
        <div className="rounded-[var(--radius-lg)] border border-ok/30 bg-ok-soft px-4 py-3 text-sm text-ok">
          {statusMsg}
        </div>
      )}

      <section className="rounded-[var(--radius-lg)] border border-line bg-surface p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-ink">
            Eje geográfico y mapa de calibración
          </h2>
          <span className="text-xs text-ink-muted">
            {initialLengthKm !== null
              ? `Longitud del eje: ${initialLengthKm.toFixed(3)} km · Calibración: ${
                  milestones.length >= 2
                    ? "Con mojones (Confianza B)"
                    : "Desde inicio del eje (Confianza C)"
                }`
              : "Sin eje cargado"}
          </span>
        </div>

        <RouteAxisMap axisGeoJson={axisGeoJson} milestones={milestones} />

        <div className="grid gap-4 pt-2 md:grid-cols-2">
          <div>
            <label
              htmlFor="update-axis"
              className="block text-xs font-medium text-ink"
            >
              Importar / reemplazar eje (GeoJSON, KML o GPX)
            </label>
            <input
              id="update-axis"
              type="file"
              disabled={busy}
              accept=".geojson,.json,.kml,.gpx"
              onChange={handleAxisUpload}
              className="mt-1 block w-full text-sm text-ink file:mr-4 file:rounded-[var(--radius-md)] file:border-0 file:bg-primary-soft file:px-4 file:py-2 file:text-xs file:font-semibold file:text-primary"
            />
          </div>

          <form onSubmit={handleSaveThreshold} className="flex items-end gap-2">
            <div className="flex-1">
              <label
                htmlFor="threshold-edit"
                className="block text-xs font-medium text-ink"
              >
                Umbral fuera de ruta (m)
              </label>
              <input
                id="threshold-edit"
                type="number"
                min="1"
                step="1"
                value={thresholdM}
                onChange={(e) => setThresholdM(e.target.value)}
                className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm font-medium text-ink hover:bg-surface-muted"
            >
              Guardar umbral
            </button>
          </form>
        </div>
      </section>

      <section className="rounded-[var(--radius-lg)] border border-line bg-surface p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-ink">
              Mojones calibrados ({milestones.length})
            </h2>
            <p className="text-xs text-ink-muted">
              Con al menos dos mojones que encierren un punto, la progresiva se
              calibra con confianza <strong>B</strong> (nunca A). Sin mojones,
              se mide desde el inicio del eje con confianza <strong>C</strong>.
            </p>
          </div>
          <div>
            <label className="cursor-pointer rounded-[var(--radius-md)] border border-line-strong bg-surface-muted px-3 py-2 text-xs font-medium text-ink hover:bg-surface-muted">
              Importar CSV (km,lat,lon,label)
              <input
                type="file"
                accept=".csv,.txt"
                disabled={busy}
                onChange={handleCsvMilestones}
                className="hidden"
              />
            </label>
          </div>
        </div>

        <form onSubmit={handleAddMilestone} className="grid gap-3 md:grid-cols-5">
          <input
            type="number"
            step="0.001"
            placeholder="km (ej: 10.500)"
            value={kmInput}
            onChange={(e) => setKmInput(e.target.value)}
            required
            className="rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
          />
          <input
            type="number"
            step="any"
            placeholder="Latitud (ej: -31.4200)"
            value={latInput}
            onChange={(e) => setLatInput(e.target.value)}
            required
            className="rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
          />
          <input
            type="number"
            step="any"
            placeholder="Longitud (ej: -64.1880)"
            value={lonInput}
            onChange={(e) => setLonInput(e.target.value)}
            required
            className="rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
          />
          <input
            type="text"
            placeholder="Etiqueta opcional"
            value={labelInput}
            onChange={(e) => setLabelInput(e.target.value)}
            className="rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-[var(--radius-md)] bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-strong disabled:opacity-50"
          >
            Agregar mojón
          </button>
        </form>

        {milestones.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line text-ink-muted">
                <tr>
                  <th className="py-2 pr-3">Progresiva (km)</th>
                  <th className="py-2 pr-3">Etiqueta</th>
                  <th className="py-2 pr-3">Coordenadas</th>
                  <th className="py-2 pr-3">Fracción eje</th>
                  <th className="py-2 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {milestones.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2 pr-3 font-medium text-ink">
                      km {Number(m.km).toFixed(3)}
                    </td>
                    <td className="py-2 pr-3 text-ink">
                      {m.label || "—"}
                    </td>
                    <td className="py-2 pr-3 font-mono text-ink-muted">
                      {Number(m.lat).toFixed(6)}, {Number(m.lon).toFixed(6)}
                    </td>
                    <td className="py-2 pr-3 font-mono text-ink-muted">
                      {m.axis_fraction !== null
                        ? `${(m.axis_fraction * 100).toFixed(2)}%`
                        : "Sin eje"}
                    </td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleDeleteMilestone(m.id)}
                        className="text-danger hover:underline"
                      >
                        Quitar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
