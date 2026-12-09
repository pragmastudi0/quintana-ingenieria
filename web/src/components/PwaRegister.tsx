"use client";

import { useEffect } from "react";

export function PwaRegister() {
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // Silencioso en caso de entorno sin soporte o modo privado estricto.
      });
    }
  }, []);

  return null;
}
