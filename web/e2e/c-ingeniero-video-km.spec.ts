import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { crearEscenarioRevision, FIXTURES, RUTA_E2E } from "./support/datos";
import { Medicion } from "./support/medicion";
import { irA } from "./support/navegacion";
import { ingresar } from "./support/sesion";

/** Recorrido c) Ingeniero: encuentra el relevamiento y descarga el video con kilometraje. */
test("ingeniero: encontrar y descargar el video con kilometraje", async ({ page }, testInfo) => {
  const { surveyId } = await crearEscenarioRevision();
  await ingresar(page, "ingeniero");
  const m = new Medicion(page);
  const main = page.getByRole("main");

  await irA(m, page, "Relevamientos");
  await m.clic(main.locator(`a[href="/relevamientos/${surveyId}"]`));
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(RUTA_E2E.code) })).toBeVisible();
  await m.clic(main.getByRole("tab", { name: "Archivos" }));

  const descarga = page.waitForEvent("download");
  await m.clic(main.getByRole("link", { name: "Descargar Video con kilometraje" }));
  const archivo = await descarga;
  const bajado = await archivo.path();
  expect(readFileSync(bajado).equals(readFileSync(path.join(FIXTURES, "video-con-km-e2e.mp4")))).toBe(true);

  const r = m.resultado(testInfo, "c-ingeniero-video-km");
  testInfo.annotations.push({ type: "medición", description: `${r.clics} clics · ${r.campos} campos · ${r.pantallas} pantallas` });
});
