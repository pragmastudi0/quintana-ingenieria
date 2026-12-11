"use client";

import { useState } from "react";
import { sha256File } from "@/lib/sha256-stream";
import { createClient } from "@/lib/supabase/client";

interface VerificationResult {
  found: boolean;
  sha256: string;
  entity_type?: string | null;
  recorded_at?: string | null;
  version_number?: number | null;
  error?: string | null;
}

const ENTITY_LABELS: Record<string, string> = {
  informe_emitido: "Informe técnico emitido (PDF inmutable)",
  video_original: "Video original inmutable",
  fotograma_evidencia: "Fotograma de evidencia inmutable",
};

export function HashVerifier() {
  const [hashInput, setHashInput] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<VerificationResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);

  async function verifyHash(sha256Hex: string) {
    setErrorMsg(null);
    setResult(null);
    setBusy(true);
    try {
      const supabase = createClient();
      const { data, error } = await supabase.rpc("verify_evidence_hash", {
        p_sha256: sha256Hex.trim().toLowerCase(),
      });
      if (error) throw new Error(error.message);
      const raw = (data ?? {}) as Record<string, unknown>;
      setResult({
        found: Boolean(raw.found),
        sha256: typeof raw.sha256 === "string" ? raw.sha256 : sha256Hex.trim().toLowerCase(),
        entity_type: typeof raw.entity_type === "string" ? raw.entity_type : null,
        recorded_at: typeof raw.recorded_at === "string" ? raw.recorded_at : null,
        version_number:
          typeof raw.version_number === "number" ? raw.version_number : null,
        error: typeof raw.error === "string" ? raw.error : null,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "No se pudo verificar el hash",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setResult(null);
    setFileName(file.name);
    setProgress(0);
    setBusy(true);
    try {
      // Auditoría B-09: hash por bloques; un video de varios GB no entra entero en memoria.
      const hex = await sha256File(file, {
        onProgress: (fraction) => setProgress(Math.round(fraction * 100)),
      });
      setHashInput(hex);
      await verifyHash(hex);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "No se pudo calcular el SHA-256 del archivo",
      );
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6 rounded-[var(--radius-lg)] border border-line bg-surface p-6">
      <div>
        <h2 className="text-base font-semibold text-ink">
          Verificación criptográfica de archivos (SHA-256)
        </h2>
        <p className="mt-1 text-xs text-ink-muted">
          El cálculo del hash SHA-256 se realiza localmente en tu navegador sin
          subir el archivo al servidor. La respuesta pública informa únicamente si
          coincide, la fecha registrada y la versión emitida (nunca ubicaciones,
          organización ni contenido).
        </p>
      </div>

      <div>
        <label className="block text-xs font-medium text-ink">
          1. Seleccionar archivo local (PDF emitido, imagen de evidencia o video original)
        </label>
        <input
          type="file"
          onChange={handleFileSelect}
          disabled={busy}
          className="mt-1 block w-full text-sm text-ink file:mr-4 file:rounded-[var(--radius-md)] file:border-0 file:bg-primary-soft file:px-4 file:py-2 file:text-xs file:font-semibold file:text-primary"
        />
        {fileName && (
          <p className="mt-1 text-xs text-ink-muted">
            Archivo analizado: <strong>{fileName}</strong>
            {progress !== null && progress < 100 && ` · calculando SHA-256… ${progress}%`}
          </p>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void verifyHash(hashInput);
        }}
        className="space-y-2"
      >
        <label className="block text-xs font-medium text-ink">
          2. O pegar hash SHA-256 (64 caracteres hexadecimales)
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={hashInput}
            onChange={(e) => setHashInput(e.target.value)}
            placeholder="e3b0c44298fc1c149afbf4c8996fb924..."
            className="flex-1 rounded-[var(--radius-md)] border border-line-strong px-3 py-2 font-mono text-xs text-ink"
          />
          <button
            type="submit"
            disabled={busy || !hashInput.trim()}
            className="rounded-[var(--radius-md)] bg-primary px-4 py-2 text-xs font-medium text-white hover:bg-primary-strong disabled:opacity-50"
          >
            {busy ? "Verificando..." : "Verificar hash"}
          </button>
        </div>
      </form>

      {errorMsg && (
        <div className="rounded-[var(--radius-lg)] border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-danger">
          {errorMsg}
        </div>
      )}

      {result && (
        <div
          className={`rounded-[var(--radius-lg)] border px-4 py-4 text-xs space-y-1.5 ${
            result.found
              ? "border-ok/30 bg-ok-soft text-ok"
              : "border-danger/30 bg-danger-soft text-danger"
          }`}
        >
          <p className="text-sm font-semibold">
            {result.found
              ? "Evidencia verificada en el registro inmutable"
              : "Hash no encontrado en el registro"}
          </p>
          <p className="font-mono break-all">SHA-256: {result.sha256}</p>
          {result.found ? (
            <>
              {result.entity_type && (
                <p>
                  <strong>Tipo:</strong>{" "}
                  {ENTITY_LABELS[result.entity_type] ?? result.entity_type}
                </p>
              )}
              {result.version_number !== null &&
                result.version_number !== undefined && (
                  <p>
                    <strong>Versión emitida:</strong> v{result.version_number}
                  </p>
                )}
              {result.recorded_at && (
                <p>
                  <strong>Fecha registrada:</strong> {result.recorded_at}
                </p>
              )}
            </>
          ) : (
            <p>
              {result.error ||
                "Ningún video original, fotograma de evidencia o informe emitido coincide con este hash."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
