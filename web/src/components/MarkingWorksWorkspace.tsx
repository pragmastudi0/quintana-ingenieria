"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  MARKING_TYPE_LABELS,
  classifyWarrantyStatus,
  filterMarkingWorks,
  type MarkingWorkStatusRow,
  type WarrantyFilter,
} from "@/lib/warranties";

interface RouteOption {
  id: string;
  code: string;
  name: string;
}

interface MarkingWorksWorkspaceProps {
  orgId: string;
  routes: RouteOption[];
  works: MarkingWorkStatusRow[];
}

export function MarkingWorksWorkspace({
  orgId,
  routes,
  works,
}: MarkingWorksWorkspaceProps) {
  const router = useRouter();
  const [routeId, setRouteId] = useState(routes[0]?.id ?? "");
  const [direction, setDirection] = useState<"ascendente" | "descendente">(
    "ascendente",
  );
  const [kmFrom, setKmFrom] = useState("");
  const [kmTo, setKmTo] = useState("");
  const [markingType, setMarkingType] = useState<"borde" | "eje" | "otras">(
    "borde",
  );
  const [material, setMaterial] = useState("");
  const [executedAt, setExecutedAt] = useState("");
  const [warrantyEndsAt, setWarrantyEndsAt] = useState("");
  const [responsible, setResponsible] = useState("");
  const [notes, setNotes] = useState("");
  const [expiringDays, setExpiringDays] = useState(90);
  const [filter, setFilter] = useState<WarrantyFilter>("todos");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const summary = useMemo(() => {
    let active = 0;
    let expiringSoon = 0;
    let expired = 0;
    let withoutSurvey = 0;
    for (const w of works) {
      const st = classifyWarrantyStatus(w.days_remaining, expiringDays);
      if (st === "vencida") expired += 1;
      else active += 1;
      if (st === "por_vencer") expiringSoon += 1;
      if (w.post_execution_surveys_count === 0) withoutSurvey += 1;
    }
    return { active, expiringSoon, expired, withoutSurvey };
  }, [works, expiringDays]);

  const filteredWorks = useMemo(
    () => filterMarkingWorks(works, filter, expiringDays),
    [works, filter, expiringDays],
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setOkMsg(null);

    if (!routeId) {
      setErrorMsg("Creá primero una ruta para asociar el trabajo.");
      return;
    }
    const fromVal = Number(kmFrom);
    const toVal = Number(kmTo);
    if (!Number.isFinite(fromVal) || !Number.isFinite(toVal)) {
      setErrorMsg("Indicá progresivas inicial y final válidas.");
      return;
    }
    if (!executedAt || !warrantyEndsAt || warrantyEndsAt < executedAt) {
      setErrorMsg(
        "La fecha de fin de garantía debe ser igual o posterior a la ejecución.",
      );
      return;
    }

    setSubmitting(true);
    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      const { error } = await supabase.from("marking_works").insert({
        org_id: orgId,
        route_id: routeId,
        direction,
        km_from: fromVal,
        km_to: toVal,
        marking_type: markingType,
        material: material.trim(),
        executed_at: executedAt,
        warranty_ends_at: warrantyEndsAt,
        responsible: responsible.trim(),
        notes: notes.trim() || null,
        created_by: user?.id ?? null,
      });
      if (error) throw new Error(error.message);

      setKmFrom("");
      setKmTo("");
      setMaterial("");
      setResponsible("");
      setNotes("");
      setOkMsg(
        "Trabajo registrado y vinculado automáticamente con los relevamientos coincidentes.",
      );
      router.refresh();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "No se pudo guardar el trabajo",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => setFilter("vigentes")}
          className="rounded-[var(--radius-lg)] border border-line bg-surface p-4 text-left hover:border-primary"
        >
          <p className="text-xs font-medium text-ink-muted">
            Garantías vigentes
          </p>
          <p className="mt-1 text-2xl font-semibold text-primary">
            {summary.active}
          </p>
        </button>
        <button
          type="button"
          onClick={() => setFilter("por_vencer")}
          className="rounded-[var(--radius-lg)] border border-warn/30 bg-warn-soft p-4 text-left hover:border-warn/30"
        >
          <p className="text-xs font-medium text-warn">
            Por vencer (≤ {expiringDays} días)
          </p>
          <p className="mt-1 text-2xl font-semibold text-warn">
            {summary.expiringSoon}
          </p>
        </button>
        <button
          type="button"
          onClick={() => setFilter("sin_relevamiento_posterior")}
          className="rounded-[var(--radius-lg)] border border-danger/30 bg-danger-soft p-4 text-left hover:border-danger/30"
        >
          <p className="text-xs font-medium text-danger">
            Sin relevamiento posterior
          </p>
          <p className="mt-1 text-2xl font-semibold text-danger">
            {summary.withoutSurvey}
          </p>
        </button>
        <button
          type="button"
          onClick={() => setFilter("vencidas")}
          className="rounded-[var(--radius-lg)] border border-line bg-surface p-4 text-left hover:border-primary"
        >
          <p className="text-xs font-medium text-ink-muted">Vencidas</p>
          <p className="mt-1 text-2xl font-semibold text-ink-muted">
            {summary.expired}
          </p>
        </button>
      </section>

      <form
        onSubmit={handleSubmit}
        className="space-y-4 rounded-[var(--radius-lg)] border border-line bg-surface p-6"
      >
        <h2 className="text-base font-semibold text-ink">
          Registrar trabajo de demarcación
        </h2>

        {errorMsg && (
          <div className="rounded-[var(--radius-md)] border border-danger/30 bg-danger-soft px-4 py-2 text-sm text-danger">
            {errorMsg}
          </div>
        )}
        {okMsg && (
          <div className="rounded-[var(--radius-md)] border border-ok/30 bg-ok-soft px-4 py-2 text-sm text-ok">
            {okMsg}
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-4">
          <div>
            <label className="block text-xs font-medium text-ink">
              Ruta *
            </label>
            <select
              value={routeId}
              onChange={(e) => setRouteId(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            >
              {routes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code} · {r.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-ink">
              Sentido *
            </label>
            <select
              value={direction}
              onChange={(e) =>
                setDirection(e.target.value as "ascendente" | "descendente")
              }
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            >
              <option value="ascendente">Ascendente</option>
              <option value="descendente">Descendente</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-ink">
              Progresiva inicial (km) *
            </label>
            <input
              type="number"
              step="0.001"
              required
              value={kmFrom}
              onChange={(e) => setKmFrom(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-ink">
              Progresiva final (km) *
            </label>
            <input
              type="number"
              step="0.001"
              required
              value={kmTo}
              onChange={(e) => setKmTo(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            />
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-4">
          <div>
            <label className="block text-xs font-medium text-ink">
              Tipo de marca *
            </label>
            <select
              value={markingType}
              onChange={(e) =>
                setMarkingType(e.target.value as "borde" | "eje" | "otras")
              }
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            >
              <option value="borde">Línea de borde</option>
              <option value="eje">Línea de eje</option>
              <option value="otras">Otras marcas</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-ink">
              Material *
            </label>
            <input
              type="text"
              required
              placeholder="Ej: Termoplástico en caliente"
              value={material}
              onChange={(e) => setMaterial(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-ink">
              Fecha ejecución *
            </label>
            <input
              type="date"
              required
              value={executedAt}
              onChange={(e) => setExecutedAt(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-ink">
              Fin de garantía *
            </label>
            <input
              type="date"
              required
              value={warrantyEndsAt}
              onChange={(e) => setWarrantyEndsAt(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            />
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-ink">
              Responsable técnico *
            </label>
            <input
              type="text"
              required
              placeholder="Ej: Ing. Responsable"
              value={responsible}
              onChange={(e) => setResponsible(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-ink">
              Observaciones (opcional)
            </label>
            <input
              type="text"
              placeholder="Lote, frente de trabajo, condiciones"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2 text-sm text-ink"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="rounded-[var(--radius-md)] bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-strong disabled:opacity-50"
        >
          {submitting ? "Registrando..." : "Registrar trabajo de demarcación"}
        </button>
      </form>

      <section className="rounded-[var(--radius-lg)] border border-line bg-surface p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ["todos", "Todos"],
                ["vigentes", "Vigentes"],
                ["por_vencer", "Por vencer"],
                ["sin_relevamiento_posterior", "Sin relevamiento posterior"],
                ["vencidas", "Vencidas"],
              ] as Array<[WarrantyFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-[var(--radius-md)] px-3 py-1.5 text-xs font-medium ${
                  filter === key
                    ? "bg-primary text-white"
                    : "border border-line-strong text-ink hover:bg-surface-muted"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 text-xs text-ink">
            Umbral por vencer (días):
            <input
              type="number"
              min="1"
              max="730"
              value={expiringDays}
              onChange={(e) =>
                setExpiringDays(Math.max(1, Number(e.target.value) || 90))
              }
              className="w-20 rounded-[var(--radius-md)] border border-line-strong px-2 py-1 text-xs"
            />
          </label>
        </div>

        {filteredWorks.length === 0 ? (
          <p className="text-sm text-ink-muted">
            No hay trabajos de demarcación para este filtro.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line text-ink-muted">
                <tr>
                  <th className="py-2 pr-3">Ruta y tramo</th>
                  <th className="py-2 pr-3">Marca / Material</th>
                  <th className="py-2 pr-3">Ejecución → Garantía</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2 pr-3">Responsable</th>
                  <th className="py-2 text-right">Relevamientos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredWorks.map((w) => {
                  const st = classifyWarrantyStatus(
                    w.days_remaining,
                    expiringDays,
                  );
                  return (
                    <tr key={w.id}>
                      <td className="py-2.5 pr-3">
                        <Link
                          href={`/rutas/${w.route_id}`}
                          className="font-semibold text-primary hover:underline"
                        >
                          {w.route_code}
                        </Link>{" "}
                        <span className="capitalize text-ink-muted">
                          ({w.direction})
                        </span>
                        <div className="num text-ink">
                          Progresiva (km) {Number(w.km_from).toFixed(3).replace(".", ",")} →{" "}
                          {Number(w.km_to).toFixed(3).replace(".", ",")}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="font-medium text-ink">
                          {MARKING_TYPE_LABELS[w.marking_type] ?? w.marking_type}
                        </div>
                        <div className="text-ink-muted">{w.material}</div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-ink">
                        {w.executed_at} → {w.warranty_ends_at}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span
                          className={`inline-block rounded-full px-2.5 py-0.5 font-medium ${
                            st === "vencida"
                              ? "bg-surface-muted text-ink"
                              : st === "por_vencer"
                                ? "bg-warn-soft text-warn"
                                : "bg-ok-soft text-ok"
                          }`}
                        >
                          {st === "vencida"
                            ? "Vencida"
                            : st === "por_vencer"
                              ? `Por vencer (${w.days_remaining} d)`
                              : `Vigente (${w.days_remaining} d)`}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-ink">
                        {w.responsible}
                      </td>
                      <td className="py-2.5 text-right">
                        <span className="font-semibold text-ink">
                          {w.post_execution_surveys_count}
                        </span>{" "}
                        {w.post_execution_surveys_count === 0 && (
                          <span className="ml-1 rounded bg-danger-soft px-1.5 py-0.5 text-[11px] font-medium text-danger">
                            Sin control
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
