import path from "node:path";
import { expect, test } from "@playwright/test";
import { FIXTURES, mojonesDe, prepararBase, RUTA_E2E } from "./support/datos";
import { Medicion } from "./support/medicion";
import { ingresar } from "./support/sesion";

/**
 * Recorrido a) Operador: desde Inicio carga un recorrido (video + GPX + 1 mojón) y lo deja
 * procesando. La subida es real (TUS contra el Supabase local); el análisis no corre porque
 * el worker no está levantado, así que el recorrido termina en «Procesando».
 */
test("operador: Inicio → cargar un recorrido (video + GPX + 1 mojón) → Procesando", async ({ page }, testInfo) => {
  await prepararBase();
  await ingresar(page, "operador");
  const m = new Medicion(page);
  const main = page.getByRole("main");

  await expect(page.getByRole("heading", { level: 1, name: /Hola/ })).toBeVisible();
  await m.clic(main.getByRole("link", { name: "Nuevo relevamiento" }).first());

  // Paso 1 · Recorrido
  await expect(page.getByRole("heading", { name: "¿Qué tramo recorriste?" })).toBeVisible();
  await m.elegir(page.getByRole("combobox", { name: "Ruta" }), { label: `${RUTA_E2E.code} · ${RUTA_E2E.name}` });
  await m.clic(page.getByRole("button", { name: "Siguiente" }));

  // Paso 2 · Archivos: video y GPX juntos
  await expect(page.getByRole("heading", { name: "Video y GPX del recorrido" })).toBeVisible();
  await m.archivo(page.locator("#video-file-input"), [
    path.join(FIXTURES, "recorrido-e2e.mov"),
    path.join(FIXTURES, "recorrido-e2e.gpx"),
  ]);
  await expect(page.getByText("Coincide con la hora del video")).toBeVisible({ timeout: 90_000 });
  await m.clic(page.getByRole("button", { name: "Siguiente" }));

  // Paso 3 · Mojones: frenar el video frente al cartel, escribir el km y usar el instante
  const km = page.getByRole("textbox", { name: "Km del cartel" });
  await expect(km).toBeVisible();
  await m.gesto(() =>
    main.locator("video").first().evaluate(async (v: HTMLVideoElement) => {
      v.pause();
      v.currentTime = 4;
      await new Promise((r) => v.addEventListener("seeked", r, { once: true }));
    }),
  );
  await m.escribir(km, "10,1");
  await m.clic(page.getByRole("button", { name: "Usar este instante" }));
  await expect(page.getByText("Instante:")).toBeVisible();
  await m.clic(page.getByRole("button", { name: "Siguiente" }));

  // Paso 4 · Procesar
  await expect(page.getByRole("heading", { name: "Revisá y procesá" })).toBeVisible();
  await expect(page.getByText("Mojones: km 10,1")).toBeVisible();
  await m.clic(page.getByRole("button", { name: "Procesar" }));

  await expect(main.getByText("Procesando").first()).toBeVisible();
  const surveyId = new URL(page.url()).pathname.split("/")[2];
  await expect.poll(() => mojonesDe(surveyId)).toBe(1);

  const r = m.resultado(testInfo, "a-operador-carga");
  testInfo.annotations.push({ type: "medición", description: `${r.clics} clics · ${r.campos} campos · ${r.pantallas} pantallas` });
});
