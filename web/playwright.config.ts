import os from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * Pruebas E2E (web/e2e). Corren contra el Supabase local (`supabase start` en la raíz) y un
 * servidor de Next propio en el puerto 3210, así no chocan con `pnpm dev` (3000).
 * Ver docs/GUIA_DE_PRUEBA.md › «Pruebas E2E».
 */
const PORT = Number(process.env.E2E_PORT ?? 3210);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;
/**
 * E2E_VERSION=origin-main o pre-rediseno corre solo la medición «antes» de esa versión
 * (e2e/antes/<versión>.spec.ts) contra un servidor de esa versión (E2E_BASE_URL).
 */
const VERSION_ANTERIOR = process.env.E2E_VERSION && process.env.E2E_VERSION !== "rama" ? process.env.E2E_VERSION : null;
const recorridos = VERSION_ANTERIOR
  ? { testMatch: new RegExp(`antes/${VERSION_ANTERIOR}\\.spec\\.ts$`) }
  : { testIgnore: [/capturas\.spec\.ts$/, /antes\//] };

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts$/,
  // Fuera de web/: si no, el servidor de desarrollo detecta los archivos nuevos y recompila
  // en medio del recorrido.
  outputDir: process.env.E2E_OUTPUT_DIR ?? path.join(os.tmpdir(), "vial-e2e-resultados"),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  use: {
    baseURL,
    locale: "es-AR",
    timezoneId: "America/Argentina/Cordoba",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
  },
  projects: [
    {
      name: "escritorio",
      ...recorridos,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
    {
      name: "celular",
      ...recorridos,
      use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    },
    {
      name: "capturas",
      testMatch: /capturas\.spec\.ts$/,
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec next dev --port ${PORT}`,
        url: `${baseURL}/login`,
        reuseExistingServer: true,
        timeout: 180_000,
      },
});
