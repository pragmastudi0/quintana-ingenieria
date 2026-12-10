import "@testing-library/jest-dom/vitest";

// Auditoría B-11: vitest 4 trae URL.createObjectURL en jsdom, pero jsdom no decodifica video,
// así que <video> nunca dispara loadedmetadata y readBrowserVideoMetadata espera 5 s por cada
// archivo. Se mantiene el entorno de vitest 3 (sin createObjectURL), que es lo que suponen los
// tests de subida.
if (typeof window !== "undefined") {
  // La función viene heredada de la clase URL de Node: se la tapa con una propiedad propia.
  for (const key of ["createObjectURL", "revokeObjectURL"]) {
    Object.defineProperty(URL, key, { value: undefined, configurable: true, writable: true });
  }
}
