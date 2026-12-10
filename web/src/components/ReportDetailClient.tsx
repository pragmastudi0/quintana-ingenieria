"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  REPORT_WATERMARK_TEXT,
  type ReportEvidenceBundle,
} from "@/lib/report-pdf";

interface ReportDetailClientProps {
  bundle: ReportEvidenceBundle;
  isClientReader: boolean;
  /** Auditoría A-03: solo el admin de la organización edita, emite y comparte. */
  canManage: boolean;
  pdfSha256: string | null;
}

export function ReportDetailClient({
  bundle,
  isClientReader,
  canManage,
  pdfSha256,
}: ReportDetailClientProps) {
  const router = useRouter();
  const isEmitted = bundle.report.status === "emitido";
  const hasSimulated =
    bundle.contains_simulated || bundle.report.contains_simulated;
  const hasInternalReview = Boolean(bundle.contains_internal_review);

  const [title, setTitle] = useState(bundle.report.title);
  const [clientName, setClientName] = useState(bundle.report.client_name);
  const [scopeText, setScopeText] = useState(bundle.report.scope_text);
  const [shareEmail, setShareEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleSaveDraft(e: React.FormEvent) {
    e.preventDefault();
    if (isEmitted || isClientReader || !canManage) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const supabase = createClient();
      const { error } = await supabase
        .from("reports")
        .update({
          title: title.trim(),
          client_name: clientName.trim(),
          scope_text: scopeText.trim(),
        })
        .eq("id", bundle.report.id);
      if (error) throw new Error(error.message);
      setStatusMsg("Borrador actualizado.");
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error guardando");
    } finally {
      setBusy(false);
    }
  }

  async function handleEmitFinal() {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/reports/${bundle.report.id}/pdf`, {
        method: "POST",
      });
      const json = (await res.json()) as {
        error?: string;
        pdf_sha256?: string;
        report?: { version_number?: number };
      };
      if (!res.ok) {
        throw new Error(json.error || "No se pudo emitir el informe");
      }
      setStatusMsg(
        `Informe emitido v${json.report?.version_number ?? 1} (inmutable). SHA-256: ${json.pdf_sha256}`,
      );
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error al emitir");
    } finally {
      setBusy(false);
    }
  }

  async function handleShare(e: React.FormEvent) {
    e.preventDefault();
    if (!shareEmail.trim() || isClientReader || !canManage || !isEmitted) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const supabase = createClient();
      const { error } = await supabase.rpc("share_report_with_email", {
        p_report_id: bundle.report.id,
        p_email: shareEmail.trim(),
      });
      // Auditoría M-02: mensaje genérico, sin revelar si el email existe.
      if (error) throw new Error("share_failed");
      setStatusMsg(`Informe compartido con ${shareEmail.trim()} (solo lectura).`);
      setShareEmail("");
    } catch {
      setErrorMsg("No se pudo compartir el informe.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {hasSimulated && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
          <strong>{REPORT_WATERMARK_TEXT}:</strong> el rango seleccionado
          contiene resultados simulados (`model_name = mock`). El PDF llevará
          marca de agua en todas las páginas y no puede emitirse como versión
          final.
        </div>
      )}

      {!hasSimulated && hasInternalReview && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
          <strong>Licencia en revisión (`internal_review`):</strong> el rango
          incluye detecciones generadas por un modelo marcado para evaluación
          interna (por ejemplo RDD2022 CC BY-SA 4.0). No puede emitirse como
          versión final hasta que un administrador apruebe el estado de licencia.
        </div>
      )}

      {isEmitted && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-xs text-emerald-950 space-y-1">
          <p className="font-semibold">
            Versión emitida e inmutable: v{bundle.report.version_number ?? 1}
          </p>
          {pdfSha256 && (
            <p className="font-mono break-all">SHA-256 del PDF: {pdfSha256}</p>
          )}
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {errorMsg}
        </div>
      )}
      {statusMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
          {statusMsg}
        </div>
      )}

      <section className="rounded-2xl border border-[#DFDBD2] bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#162328]">
              {bundle.report.title}
            </h2>
            <p className="text-xs text-[#526066]">
              {bundle.route.code} · Sentido {bundle.report.direction} ·{" "}
              {bundle.report.date_from} → {bundle.report.date_to}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a
              href={`/api/reports/${bundle.report.id}/pdf`}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-[#0F3D4C] px-4 py-2 text-xs font-medium text-[#0F3D4C] hover:bg-[#EEF2F3]"
            >
              Descargar PDF ({isEmitted ? `v${bundle.report.version_number}` : "borrador"})
            </a>
            {canManage && !isEmitted && (
              <button
                type="button"
                disabled={busy || hasSimulated || hasInternalReview}
                onClick={handleEmitFinal}
                title={
                  hasSimulated
                    ? "No se puede emitir con datos simulados"
                    : hasInternalReview
                      ? "No se puede emitir con modelos en estado internal_review"
                      : "Congela la versión final con SHA-256"
                }
                className="rounded-lg bg-[#0F3D4C] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B2E39] disabled:opacity-40"
              >
                Emitir versión final (inmutable)
              </button>
            )}
          </div>
        </div>

        {canManage && !isEmitted && (
          <form onSubmit={handleSaveDraft} className="space-y-3 border-t border-[#ECE8DF] pt-4">
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-[#39464B]">
                  Título
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#39464B]">
                  Comitente
                </label>
                <input
                  type="text"
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-xs"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#39464B]">
                Alcance
              </label>
              <textarea
                rows={2}
                value={scopeText}
                onChange={(e) => setScopeText(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-xs"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg border border-[#C9C4B8] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#F1EFE9]"
            >
              Guardar borrador
            </button>
          </form>
        )}
      </section>

      {canManage && isEmitted && (
        <section className="rounded-2xl border border-[#DFDBD2] bg-white p-6 space-y-3">
          <h2 className="text-sm font-semibold text-[#162328]">
            Compartir con lector del comitente (solo lectura)
          </h2>
          <form onSubmit={handleShare} className="flex flex-wrap gap-2">
            <input
              type="email"
              required
              placeholder="comitente@vial.local"
              value={shareEmail}
              onChange={(e) => setShareEmail(e.target.value)}
              className="flex-1 rounded-lg border border-[#C9C4B8] px-3 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-[#0F3D4C] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B2E39]"
            >
              Compartir acceso
            </button>
          </form>
        </section>
      )}

      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-2xl border border-[#DFDBD2] bg-white p-6 space-y-2 text-xs">
          <h3 className="text-sm font-semibold text-[#162328]">
            Observaciones validadas incluidas ({bundle.validated_observations.length})
          </h3>
          {bundle.validated_observations.length === 0 ? (
            <p className="text-[#526066]">
              Sin observaciones validadas en este período.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {bundle.validated_observations.map((o) => (
                <li key={o.id} className="border-b border-[#ECE8DF] pb-1.5">
                  <strong>{o.effective_class_label}</strong> ({o.validation_status})
                  · {o.survey_date} · km{" "}
                  {o.chainage_km !== null ? Number(o.chainage_km).toFixed(3) : "-"}
                  {" · "}Validó: {o.validator_name}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-2xl border border-[#DFDBD2] bg-white p-6 space-y-2 text-xs">
          <h3 className="text-sm font-semibold text-[#162328]">
            Anexo SHA-256 ({bundle.original_videos.length} videos ·{" "}
            {bundle.evidence_frames.length} fotogramas)
          </h3>
          <ul className="space-y-1 font-mono text-[11px] text-[#39464B]">
            {bundle.original_videos.map((v) => (
              <li key={v.id} className="break-all">
                [VIDEO] {v.original_filename}: {v.sha256 || "pendiente"}
              </li>
            ))}
            {bundle.evidence_frames.map((f) => (
              <li key={f.frame_id} className="break-all">
                [FRAME km {f.chainage_km ?? "-"}]: {f.sha256}
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
