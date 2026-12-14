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
        <div className="rounded-[var(--radius-lg)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger">
          {error}
        </div>
      )}

      <section className="space-y-3 rounded-[var(--radius-lg)] border border-line bg-surface p-6">
        <h2 className="text-base font-semibold text-ink">
          Corridas con licencia en revisión (internal_review)
        </h2>
        {runs.length === 0 && (
          <p className="text-sm text-ink-muted">No hay corridas pendientes de aprobación.</p>
        )}
        {runs.map((run) => {
          const reason = reasons[run.id] ?? "";
          const valid = reason.trim().length >= LICENSE_REASON_MIN_CHARS;
          const fieldId = `motivo-${run.id}`;
          return (
            <div key={run.id} className="space-y-2 rounded-[var(--radius-lg)] border border-line p-4">
              <p className="text-sm text-ink">
                <strong>{run.survey_label}</strong> · {run.model_name} {run.model_version} ·{" "}
                {run.created_at.slice(0, 10)}
              </p>
              <label htmlFor={fieldId} className="block text-xs font-medium text-ink">
                Motivo de la aprobación (obligatorio, mínimo {LICENSE_REASON_MIN_CHARS} caracteres)
              </label>
              <textarea
                id={fieldId}
                value={reason}
                onChange={(e) => setReasons((prev) => ({ ...prev, [run.id]: e.target.value }))}
                rows={2}
                className="w-full rounded-[var(--radius-md)] border border-line p-2 text-sm"
              />
              <button
                type="button"
                onClick={() => approve(run.id)}
                disabled={!valid || busyId === run.id}
                className="rounded-[var(--radius-md)] bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                Aprobar licencia (verified)
              </button>
            </div>
          );
        })}
      </section>

      <section className="space-y-3 rounded-[var(--radius-lg)] border border-line bg-surface p-6">
        <h2 className="text-base font-semibold text-ink">Registro de cambios de licencia</h2>
        {history.length === 0 ? (
          <p className="text-sm text-ink-muted">Todavía no hay cambios registrados.</p>
        ) : (
          <ul className="space-y-2 text-sm text-ink">
            {history.map((h) => (
              <li key={h.id} className="rounded-[var(--radius-md)] bg-canvas p-3">
                <p>
                  {h.created_at.replace("T", " ").slice(0, 19)} · {h.actor_email ?? "(usuario)"} ·
                  corrida {h.run_id.slice(0, 8)} · {h.from_license} → {h.to_license}
                </p>
                <p className="text-xs text-ink-muted">Motivo: {h.reason}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
