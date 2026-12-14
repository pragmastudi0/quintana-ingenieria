import path from "node:path";
import { expect, test } from "@playwright/test";
import { crearEscenarioRevision, decisionesDe, DETERIOROS, FIXTURES, mojonesDe, prepararBase, RUTA_E2E } from "../support/datos";
import { Medicion } from "../support/medicion";
import { ingresar } from "../support/sesion";

/**
 * Medición «antes» sobre 2776e2e: el estado al empezar el Paso 3 del rediseño (docs/UX_REDISENO.md
 * §8). Ya tenía el asistente de 4 pasos y la grilla de revisión; no tenía el rediseño.
 * Solo corre contra esa versión: ver docs/GUIA_DE_PRUEBA.md › «Medir una versión anterior».
 */
test.skip(process.env.E2E_VERSION !== "pre-rediseno", "Solo para medir 2776e2e (E2E_VERSION=pre-rediseno).");

test("a) operador: cargar un recorrido (video + GPX + 1 mojón) → Analizando", async ({ page }, testInfo) => {
  await prepararBase();
  await ingresar(page, "operador");
  const m = new Medicion(page);
  const main = page.getByRole("main");

  await m.clic(main.getByRole("link", { name: "+ Nuevo relevamiento" }));
  await expect(page.getByRole("heading", { name: "¿Qué tramo recorriste?" })).toBeVisible();
  await m.elegir(page.getByRole("combobox", { name: "Ruta" }), { label: `${RUTA_E2E.code} · ${RUTA_E2E.name}` });
  await m.clic(page.getByRole("button", { name: "Siguiente" }));

  await m.archivo(page.locator("#video-file-input"), [
    path.join(FIXTURES, "recorrido-e2e.mov"),
    path.join(FIXTURES, "recorrido-e2e.gpx"),
  ]);
  await expect(page.getByText("Coincide con la hora del video")).toBeVisible({ timeout: 90_000 });
  await m.clic(page.getByRole("button", { name: "Siguiente" }));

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

  await expect(page.getByText("Mojones: km 10,1")).toBeVisible();
  await m.clic(page.getByRole("button", { name: "Procesar" }));
  // En esta versión el estado se llamaba «Analizando el recorrido».
  await expect(page.getByRole("heading", { name: "Analizando el recorrido" })).toBeVisible();
  const surveyId = new URL(page.url()).pathname.split("/")[2];
  await expect.poll(() => mojonesDe(surveyId)).toBe(1);

  m.resultado(testInfo, "a-operador-carga");
});

test("b) revisar 10 deterioros (grilla y ✓/✗) y armar un borrador de informe", async ({ page }, testInfo) => {
  const { surveyId } = await crearEscenarioRevision();
  // En esta versión el ingeniero (validador) todavía no podía crear borradores: lo hace el admin.
  await ingresar(page, "admin");
  const m = new Medicion(page);
  const main = page.getByRole("main");
  const total = DETERIOROS.alta + DETERIOROS.baja;

  await m.clic(main.locator(`a[href="/relevamientos/${surveyId}"]`).first());
  await m.clic(main.getByRole("link", { name: "Ver resultados" }).first());
  await m.clic(main.getByRole("button", { name: `Confirmar las ${DETERIOROS.alta} marcadas` }));
  await m.clic(main.getByRole("tab", { name: /^Media/ }));
  const decisiones = ["Confirmar", "Confirmar", "Confirmar", "Descartar"] as const;
  for (const [i, d] of decisiones.entries()) {
    await expect(main.getByText(`${i} de ${DETERIOROS.baja}`)).toBeVisible();
    await m.clic(main.getByRole("button", { name: d === "Confirmar" ? "Confirmar C" : "Descartar D", exact: true }));
  }
  await expect.poll(() => decisionesDe(surveyId)).toEqual({ confirmado: total - 1, rechazado: 1 });

  await m.clic(page.getByRole("link", { name: /Panel|Volver/ }).first());
  await m.clic(main.getByRole("link", { name: "Informes defendibles" }));
  const titulo = `Informe E2E ${surveyId.slice(0, 8)}`;
  await m.escribir(main.getByPlaceholder("Ej: Estado del soporte pavimento – RP 34"), titulo);
  await m.escribir(main.getByPlaceholder("Ej: Dirección Provincial de Vialidad de Córdoba"), "Comitente de prueba E2E");
  await m.clic(main.getByRole("button", { name: "Crear borrador" }));
  await expect(page.getByText(titulo).first()).toBeVisible();

  m.resultado(testInfo, "b-ingeniero-revision-informe");
});

test("c) encontrar y descargar el video con kilometraje", async ({ page }, testInfo) => {
  const { surveyId } = await crearEscenarioRevision();
  await ingresar(page, "ingeniero");
  const m = new Medicion(page);
  const main = page.getByRole("main");

  await m.clic(main.getByRole("link", { name: "Ver relevamientos" }));
  await page.waitForURL(/relevamientos$/);
  await m.clic(main.locator(`a[href="/relevamientos/${surveyId}"]`).first());
  const enlace = main.getByRole("link", { name: "Descargar video rotulado" });
  await expect(enlace).toBeVisible();
  const descarga = page.waitForEvent("download", { timeout: 10_000 }).then(() => "descarga").catch(() => "abre en la pestaña");
  await m.clic(enlace);
  testInfo.annotations.push({ type: "resultado", description: await descarga });

  m.resultado(testInfo, "c-ingeniero-video-km");
});
