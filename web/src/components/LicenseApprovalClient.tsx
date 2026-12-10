"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";

export const LICENSE_REASON_MIN_CHARS = 10;

export interface PendingLicenseRun {
  id: string;
  model_name: string;
  model_version: string;
  created_at: string;
  survey_label: string;
}

export interface LicenseHistoryEntry {
  id: string;
  run_id: string;
  created_at: string;
  actor_email: string | null;
  reason: string;
  from_license: string;
  to_license: string;
}

interface Props {
  runs: PendingLicenseRun[];
  history: LicenseHistoryEntry[];
}

/**
 * Aprobación de licencias de modelo por corrida (auditoría B-05). Solo admin: la base lo exige
 * en set_run_license_status. El motivo es obligatorio y queda registrado con quién y cuándo.
 */
export function LicenseApprovalClient({ runs, history }: Props) {
  const router = useRouter();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function approve(runId: string) {
    const reason = (reasons[runId] ?? "").trim();
    if (reason.length < LICENSE_REASON_MIN_CHARS) return;
    setBusyId(runId);
    setError(null);
    try {
      const supabase = createClient();
      const { error: rpcError } = await supabase.rpc("set_run_license_status", {
        p_run_id: runId,
        p_license_status: "verified",
        p_reason: reason,
      });
      if (rpcError) throw new Error(rpcError.message);
      setReasons((prev) => ({ ...prev, [runId]: "" }));
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo aprobar la licencia");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {error}
        </div>
      )}

      <section className="space-y-3 rounded-2xl border border-[#DFDBD2] bg-white p-6">
        <h2 className="text-base font-semibold text-[#162328]">
          Corridas con licencia en revisión (internal_review)
        </h2>
        {runs.length === 0 && (
          <p className="text-sm text-[#526066]">No hay corridas pendientes de aprobación.</p>
        )}
        {runs.map((run) => {
          const reason = reasons[run.id] ?? "";
          const valid = reason.trim().length >= LICENSE_REASON_MIN_CHARS;
          const fieldId = `motivo-${run.id}`;
          return (
            <div key={run.id} className="space-y-2 rounded-xl border border-[#E3DFD6] p-4">
              <p className="text-sm text-[#162328]">
                <strong>{run.survey_label}</strong> · {run.model_name} {run.model_version} ·{" "}
                {run.created_at.slice(0, 10)}
              </p>
              <label htmlFor={fieldId} className="block text-xs font-medium text-[#39464B]">
                Motivo de la aprobación (obligatorio, mínimo {LICENSE_REASON_MIN_CHARS} caracteres)
              </label>
              <textarea
                id={fieldId}
                value={reason}
                onChange={(e) => setReasons((prev) => ({ ...prev, [run.id]: e.target.value }))}
                rows={2}
                className="w-full rounded-lg border border-[#DFDBD2] p-2 text-sm"
              />
              <button
                type="button"
                onClick={() => approve(run.id)}
                disabled={!valid || busyId === run.id}
                className="rounded-lg bg-[#0F3D4C] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                Aprobar licencia (verified)
              </button>
            </div>
          );
        })}
      </section>

      <section className="space-y-3 rounded-2xl border border-[#DFDBD2] bg-white p-6">
        <h2 className="text-base font-semibold text-[#162328]">Registro de cambios de licencia</h2>
        {history.length === 0 ? (
          <p className="text-sm text-[#526066]">Todavía no hay cambios registrados.</p>
        ) : (
          <ul className="space-y-2 text-sm text-[#39464B]">
            {history.map((h) => (
              <li key={h.id} className="rounded-lg bg-[#F8F7F4] p-3">
                <p>
                  {h.created_at.replace("T", " ").slice(0, 19)} · {h.actor_email ?? "(usuario)"} ·
                  corrida {h.run_id.slice(0, 8)} · {h.from_license} → {h.to_license}
                </p>
                <p className="text-xs text-[#526066]">Motivo: {h.reason}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
