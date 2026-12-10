"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";

export interface ReportSummaryRow {
  id: string;
  route_id: string;
  direction: "ascendente" | "descendente";
  marking_work_id: string | null;
  date_from: string;
  date_to: string;
  title: string;
  client_name: string;
  status: "borrador" | "emitido";
  version_number: number | null;
  contains_simulated: boolean;
  pdf_sha256: string | null;
  emitted_at: string | null;
  created_at: string;
  route_label?: string;
}

interface RouteOption {
  id: string;
  code: string;
  name: string;
}

interface MarkingWorkOption {
  id: string;
  route_id: string;
  direction: "ascendente" | "descendente";
  marking_type: string;
  km_from: number;
  km_to: number;
  executed_at: string;
  warranty_ends_at: string;
}

interface ReportsListClientProps {
  orgId: string;
  isClientReader: boolean;
  /** Auditoría A-03: solo el admin crea borradores de informe. */
  canManage: boolean;
  routes: RouteOption[];
  markingWorks: MarkingWorkOption[];
  reports: ReportSummaryRow[];
}

export function ReportsListClient({
  orgId,
  isClientReader,
  canManage,
  routes,
  markingWorks,
  reports,
}: ReportsListClientProps) {
  const router = useRouter();
  const [routeId, setRouteId] = useState(routes[0]?.id ?? "");
  const [direction, setDirection] = useState<"ascendente" | "descendente">(
    "ascendente",
  );
  const [markingWorkId, setMarkingWorkId] = useState("");
  const [dateFrom, setDateFrom] = useState("2026-01-01");
  const [dateTo, setDateTo] = useState("2026-12-31");
  const [title, setTitle] = useState("");
  const [clientName, setClientName] = useState("");
  const [scopeText, setScopeText] = useState(
    "Evaluación cronológica de pavimento y estado visual de la demarcación horizontal.",
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  function handleSelectWork(workId: string) {
    setMarkingWorkId(workId);
    const work = markingWorks.find((w) => w.id === workId);
    if (work) {
      setRouteId(work.route_id);
      setDirection(work.direction);
      setDateFrom(work.executed_at);
      setDateTo(work.warranty_ends_at);
    }
  }

  async function handleCreateDraft(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    if (!routeId) {
      setErrorMsg("Seleccioná una ruta para generar el informe.");
      return;
    }
    setSubmitting(true);
    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      const { data: created, error } = await supabase
        .from("reports")
        .insert({
          org_id: orgId,
          route_id: routeId,
          direction,
          marking_work_id: markingWorkId || null,
          date_from: dateFrom,
          date_to: dateTo,
          title: title.trim(),
          client_name: clientName.trim(),
          scope_text: scopeText.trim(),
          created_by: user?.id ?? null,
        })
        .select("id")
        .single();

      if (error || !created) {
        throw new Error(error?.message || "No se pudo crear el borrador");
      }
      router.push(`/informes/${created.id}`);
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error creando informe");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      {canManage && !isClientReader && (
        <form
          onSubmit={handleCreateDraft}
          className="space-y-4 rounded-2xl border border-[#DFDBD2] bg-white p-6"
        >
          <h2 className="text-base font-semibold text-[#162328]">
            Nuevo borrador de informe defendible
          </h2>

          {errorMsg && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
              {errorMsg}
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-[#39464B]">
                Vincular trabajo de demarcación (opcional)
              </label>
              <select
                value={markingWorkId}
                onChange={(e) => handleSelectWork(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
              >
                <option value="">Sin trabajo específico (por ruta y fechas)</option>
                {markingWorks.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.marking_type} · km {Number(w.km_from).toFixed(1)}–
                    {Number(w.km_to).toFixed(1)} ({w.executed_at})
                  </option>
                ))}
              </select>
            </div>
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
          </div>

          <div className="grid gap-4 md:grid-cols-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-[#39464B]">
                Título del informe *
              </label>
              <input
                type="text"
                required
                placeholder="Ej: Estado del soporte pavimento – RP 34"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#39464B]">
                Fecha desde *
              </label>
              <input
                type="date"
                required
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#39464B]">
                Fecha hasta *
              </label>
              <input
                type="date"
                required
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
              />
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[#39464B]">
                Comitente *
              </label>
              <input
                type="text"
                required
                placeholder="Ej: Dirección Provincial de Vialidad de Córdoba"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#39464B]">
                Alcance *
              </label>
              <input
                type="text"
                required
                value={scopeText}
                onChange={(e) => setScopeText(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328]"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-[#0F3D4C] px-4 py-2 text-sm font-medium text-white hover:bg-[#0B2E39] disabled:opacity-50"
          >
            {submitting ? "Creando..." : "Crear borrador"}
          </button>
        </form>
      )}

      <section className="rounded-2xl border border-[#DFDBD2] bg-white p-6">
        <h2 className="text-base font-semibold text-[#162328]">
          {isClientReader
            ? `Informes compartidos (${reports.length})`
            : `Informes técnicos (${reports.length})`}
        </h2>

        {reports.length === 0 ? (
          <p className="mt-3 text-sm text-[#526066]">
            {isClientReader
              ? "Todavía no hay informes compartidos con tu usuario."
              : "Todavía no hay informes creados."}
          </p>
        ) : (
          <div className="mt-4 divide-y divide-[#ECE8DF]">
            {reports.map((rep) => (
              <Link
                key={rep.id}
                href={`/informes/${rep.id}`}
                className="flex flex-wrap items-center justify-between gap-4 py-3 hover:bg-[#FAF9F6] px-2 rounded-lg"
              >
                <div>
                  <p className="text-sm font-semibold text-[#162328]">
                    {rep.title}
                  </p>
                  <p className="text-xs text-[#526066]">
                    Comitente: {rep.client_name} ·{" "}
                    {rep.route_label ? `${rep.route_label} · ` : ""}
                    {rep.date_from} → {rep.date_to}
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  {rep.contains_simulated && (
                    <span className="rounded-full bg-amber-100 px-2.5 py-0.5 font-medium text-amber-900">
                      Contiene simulados
                    </span>
                  )}
                  <span
                    className={`rounded-full px-2.5 py-0.5 font-semibold ${
                      rep.status === "emitido"
                        ? "bg-emerald-100 text-emerald-900"
                        : "bg-slate-200 text-slate-800"
                    }`}
                  >
                    {rep.status === "emitido"
                      ? `Emitido v${rep.version_number ?? 1}`
                      : "Borrador"}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
