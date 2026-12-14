"use client";

import { useEffect, useState } from "react";

/** Umbral a partir del cual conviene no subir por datos móviles. */
export const CELLULAR_WARNING_BYTES = 500 * 1024 * 1024;

/** Aviso (sin bloquear) si el navegador informa conexión celular y el video es grande. */
export function cellularWarning(sizeBytes: number, connectionType: string | undefined | null): string | null {
  if (connectionType !== "cellular" || sizeBytes <= CELLULAR_WARNING_BYTES) return null;
  const gb = (sizeBytes / 1024 ** 3).toFixed(1).replace(".", ",");
  return `Este video pesa ${gb} GB. Te conviene subirlo con Wi-Fi.`;
}

interface NetworkInformationLike {
  type?: string;
  addEventListener?: (ev: "change", cb: () => void) => void;
  removeEventListener?: (ev: "change", cb: () => void) => void;
}

/** Tipo de conexión según la Network Information API, cuando el navegador la ofrece. */
export function useConnectionType(): string | undefined {
  const [type, setType] = useState<string | undefined>(undefined);
  useEffect(() => {
    const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
    if (!conn) return;
    const update = () => setType(conn.type);
    update();
    conn.addEventListener?.("change", update);
    return () => conn.removeEventListener?.("change", update);
  }, []);
  return type;
}
