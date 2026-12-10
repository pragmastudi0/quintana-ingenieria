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
    <div className="space-y-6 rounded-2xl border border-[#DFDBD2] bg-white p-6">
      <div>
        <h2 className="text-base font-semibold text-[#162328]">
          Verificación criptográfica de archivos (SHA-256)
        </h2>
        <p className="mt-1 text-xs text-[#526066]">
          El cálculo del hash SHA-256 se realiza localmente en tu navegador sin
          subir el archivo al servidor. La respuesta pública informa únicamente si
          coincide, la fecha registrada y la versión emitida (nunca ubicaciones,
          organización ni contenido).
        </p>
      </div>

      <div>
        <label className="block text-xs font-medium text-[#39464B]">
          1. Seleccionar archivo local (PDF emitido, imagen de evidencia o video original)
        </label>
        <input
          type="file"
          onChange={handleFileSelect}
          disabled={busy}
          className="mt-1 block w-full text-sm text-[#39464B] file:mr-4 file:rounded-lg file:border-0 file:bg-[#EEF2F3] file:px-4 file:py-2 file:text-xs file:font-semibold file:text-[#0F3D4C]"
        />
        {fileName && (
          <p className="mt-1 text-xs text-[#526066]">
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
        <label className="block text-xs font-medium text-[#39464B]">
          2. O pegar hash SHA-256 (64 caracteres hexadecimales)
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={hashInput}
            onChange={(e) => setHashInput(e.target.value)}
            placeholder="e3b0c44298fc1c149afbf4c8996fb924..."
            className="flex-1 rounded-lg border border-[#C9C4B8] px-3 py-2 font-mono text-xs text-[#162328]"
          />
          <button
            type="submit"
            disabled={busy || !hashInput.trim()}
            className="rounded-lg bg-[#0F3D4C] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B2E39] disabled:opacity-50"
          >
            {busy ? "Verificando..." : "Verificar hash"}
          </button>
        </div>
      </form>

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      {result && (
        <div
          className={`rounded-xl border px-4 py-4 text-xs space-y-1.5 ${
            result.found
              ? "border-emerald-300 bg-emerald-50 text-emerald-950"
              : "border-rose-300 bg-rose-50 text-rose-950"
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
