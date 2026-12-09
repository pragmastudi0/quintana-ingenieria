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
          className="rounded-2xl border border-[#DFDBD2] bg-white p-4 text-left hover:border-[#0F3D4C]"
        >
          <p className="text-xs font-medium text-[#526066]">
            Garantías vigentes
          </p>
          <p className="mt-1 text-2xl font-semibold text-[#0F3D4C]">
            {summary.active}
          </p>
        </button>
        <button
          type="button"
          onClick={() => setFilter("por_vencer")}
          className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-left hover:border-amber-400"
        >
          <p className="text-xs font-medium text-amber-900">
            Por vencer (≤ {expiringDays} días)
          </p>
          <p className="mt-1 text-2xl font-semibold text-amber-900">
            {summary.expiringSoon}
          </p>
        </button>
        <button
          type="button"
          onClick={() => setFilter("sin_relevamiento_posterior")}
          className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-left hover:border-rose-400"
        >
          <p className="text-xs font-medium text-rose-900">
            Sin relevamiento posterior
          </p>
          <p className="mt-1 text-2xl font-semibold text-rose-900">
            {summary.withoutSurvey}
          </p>
        </button>
        <button
          type="button"
          onClick={() => setFilter("vencidas")}
          className="rounded-2xl border border-[#DFDBD2] bg-white p-4 text-left hover:border-[#0F3D4C]"
        >
          <p className="text-xs font-medium text-[#526066]">Vencidas</p>
          <p className="mt-1 text-2xl font-semibold text-[#526066]">
            {summary.expired}
          </p>
        </button>
      </section>

      <form
        onSubmit={handleSubmit}
        className="space-y-4 rounded-2xl border border-[#DFDBD2] bg-white p-6"
      >
        <h2 className="text-base font-semibold text-[#162328]">
          Registrar trabajo de demarcación
        </h2>

        {errorMsg && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
            {errorMsg}
          </div>
        )}
        {okMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-900">
            {okMsg}
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-4">
          <div>
            <label className="block text-xs font-medium text-[#39464B]">
              Ruta *
            </label>
            <select
              value={routeId}
              onChange={(e) => setRouteId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
            >
              {routes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code} · {r.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#39464B]">
              Sentido *
            </label>
            <select
              value={direction}
              onChange={(e) =>
                setDirection(e.target.value as "ascendente" | "descendente")
              }
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
            >
              <option value="ascendente">Ascendente</option>
              <option value="descendente">Descendente</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#39464B]">
              Progresiva inicial (km) *
            </label>
            <input
              type="number"
              step="0.001"
              required
              value={kmFrom}
              onChange={(e) => setKmFrom(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#39464B]">
              Progresiva final (km) *
            </label>
            <input
              type="number"
              step="0.001"
              required
              value={kmTo}
              onChange={(e) => setKmTo(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
            />
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-4">
          <div>
            <label className="block text-xs font-medium text-[#39464B]">
              Tipo de marca *
            </label>
            <select
              value={markingType}
              onChange={(e) =>
                setMarkingType(e.target.value as "borde" | "eje" | "otras")
              }
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
            >
              <option value="borde">Línea de borde</option>
              <option value="eje">Línea de eje</option>
              <option value="otras">Otras marcas</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#39464B]">
              Material *
            </label>
            <input
              type="text"
              required
              placeholder="Ej: Termoplástico en caliente"
              value={material}
              onChange={(e) => setMaterial(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#39464B]">
              Fecha ejecución *
            </label>
            <input
              type="date"
              required
              value={executedAt}
              onChange={(e) => setExecutedAt(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#39464B]">
              Fin de garantía *
            </label>
            <input
              type="date"
              required
              value={warrantyEndsAt}
              onChange={(e) => setWarrantyEndsAt(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
            />
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[#39464B]">
              Responsable técnico *
            </label>
            <input
              type="text"
              required
              placeholder="Ej: Ing. Responsable"
              value={responsible}
              onChange={(e) => setResponsible(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#39464B]">
              Observaciones (opcional)
            </label>
            <input
              type="text"
              placeholder="Lote, frente de trabajo, condiciones"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="rounded-lg bg-[#0F3D4C] px-4 py-2 text-sm font-medium text-white hover:bg-[#0B2E39] disabled:opacity-50"
        >
          {submitting ? "Registrando..." : "Registrar trabajo de demarcación"}
        </button>
      </form>

      <section className="rounded-2xl border border-[#DFDBD2] bg-white p-6 space-y-4">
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
                className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                  filter === key
                    ? "bg-[#0F3D4C] text-white"
                    : "border border-[#C9C4B8] text-[#162328] hover:bg-[#F1EFE9]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 text-xs text-[#39464B]">
            Umbral por vencer (días):
            <input
              type="number"
              min="1"
              max="730"
              value={expiringDays}
              onChange={(e) =>
                setExpiringDays(Math.max(1, Number(e.target.value) || 90))
              }
              className="w-20 rounded-lg border border-[#C9C4B8] px-2 py-1 text-xs"
            />
          </label>
        </div>

        {filteredWorks.length === 0 ? (
          <p className="text-sm text-[#526066]">
            No hay trabajos de demarcación para este filtro.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#DFDBD2] text-[#526066]">
                <tr>
                  <th className="py-2 pr-3">Ruta y tramo</th>
                  <th className="py-2 pr-3">Marca / Material</th>
                  <th className="py-2 pr-3">Ejecución → Garantía</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2 pr-3">Responsable</th>
                  <th className="py-2 text-right">Relevamientos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ECE8DF]">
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
                          className="font-semibold text-[#0F3D4C] hover:underline"
                        >
                          {w.route_code}
                        </Link>{" "}
                        <span className="capitalize text-[#526066]">
                          ({w.direction})
                        </span>
                        <div className="text-[#39464B]">
                          km {Number(w.km_from).toFixed(3)} → km{" "}
                          {Number(w.km_to).toFixed(3)}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="font-medium text-[#162328]">
                          {MARKING_TYPE_LABELS[w.marking_type] ?? w.marking_type}
                        </div>
                        <div className="text-[#526066]">{w.material}</div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-[#39464B]">
                        {w.executed_at} → {w.warranty_ends_at}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span
                          className={`inline-block rounded-full px-2.5 py-0.5 font-medium ${
                            st === "vencida"
                              ? "bg-slate-200 text-slate-700"
                              : st === "por_vencer"
                                ? "bg-amber-100 text-amber-900"
                                : "bg-emerald-100 text-emerald-900"
                          }`}
                        >
                          {st === "vencida"
                            ? "Vencida"
                            : st === "por_vencer"
                              ? `Por vencer (${w.days_remaining} d)`
                              : `Vigente (${w.days_remaining} d)`}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-[#39464B]">
                        {w.responsible}
                      </td>
                      <td className="py-2.5 text-right">
                        <span className="font-semibold text-[#162328]">
                          {w.post_execution_surveys_count}
                        </span>{" "}
                        {w.post_execution_surveys_count === 0 && (
                          <span className="ml-1 rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-medium text-rose-800">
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
