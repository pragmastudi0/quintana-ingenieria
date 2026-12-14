import path from "node:path";
import { expect, test } from "@playwright/test";
import { crearEscenarioRevision, decisionesDe, DETERIOROS, FIXTURES, mojonesDe, prepararBase } from "../support/datos";
import { Medicion } from "../support/medicion";
import { ingresar } from "../support/sesion";

/**
 * Medición «antes» sobre origin/main (b5e7469, antes de los 27 commits del PR #1).
 * Solo corre contra esa versión: ver docs/GUIA_DE_PRUEBA.md › «Medir una versión anterior».
 * Mismos tres recorridos que web/e2e, con la interfaz de entonces.
 */
test.skip(process.env.E2E_VERSION !== "origin-main", "Solo para medir origin/main (E2E_VERSION=origin-main).");

test("a) operador: cargar un recorrido (video + GPX + 1 mojón) → En cola", async ({ page }, testInfo) => {
  await prepararBase();
  await ingresar(page, "operador");
  const m = new Medicion(page);
  const main = page.getByRole("main");

  await m.clic(main.getByRole("link", { name: "+ Nuevo relevamiento" }));
  await expect(page.getByRole("heading", { name: "Nuevo relevamiento vial" })).toBeVisible();
  // La ruta E2E es la única: viene elegida. Sentido, fecha y GPS quedan como vienen.
  await m.clic(page.getByRole("button", { name: "Crear y cargar videos" }));
  await page.waitForURL(/relevamientos\/[0-9a-f-]{36}$/);

  await m.archivo(page.locator("#video-file-input"), path.join(FIXTURES, "recorrido-e2e.mov"));
  await m.archivo(page.locator("#gps-file-input"), path.join(FIXTURES, "recorrido-e2e.gpx"));
  await expect(page.getByRole("button", { name: "Reemplazar GPX" })).toBeVisible({ timeout: 90_000 });

  await m.clic(page.getByRole("button", { name: "Configurar mojones" }));
  const km = page.getByRole("textbox", { name: "Mojón A km" });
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
  await expect(page.getByRole("textbox", { name: "Mojón A instante" })).toHaveValue("00:04");
  await m.clic(page.getByRole("button", { name: "Guardar referencia de progresivas" }));
  await m.clic(page.getByRole("button", { name: "Iniciar procesamiento" }));
  await expect(main.getByText("En cola").first()).toBeVisible();
  const surveyId = new URL(page.url()).pathname.split("/")[2];
  await expect.poll(() => mojonesDe(surveyId)).toBe(1);

  m.resultado(testInfo, "a-operador-carga");
});

test("b) revisar 10 deterioros (uno por uno) y armar un borrador de informe", async ({ page }, testInfo) => {
  const { surveyId } = await crearEscenarioRevision();
  // En esta versión el ingeniero (validador) no podía crear borradores: lo hace el admin.
  await ingresar(page, "admin");
  const m = new Medicion(page);
  const main = page.getByRole("main");
  const total = DETERIOROS.alta + DETERIOROS.baja;

  await m.clic(main.locator(`a[href="/relevamientos/${surveyId}"]`).first());
  await m.clic(main.getByRole("link", { name: "Ver resultados y mapa" }));
  await expect(page.getByRole("heading", { level: 1, name: /Resultados y validación/ })).toBeVisible();

  // Sin grilla: cada deterioro se elige en la lista, se decide y se guarda.
  const items = main.getByRole("button", { name: /^Bache Detectado por IA/ });
  for (let i = 0; i < total; i++) {
    await m.clic(items.first());
    await m.clic(main.getByRole("button", { name: i === total - 1 ? "Rechazar" : "Confirmar", exact: true }));
    await m.clic(main.getByRole("button", { name: "Guardar validación" }));
    await expect(items).toHaveCount(total - i - 1);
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
  // En esta versión el enlace también abría el video en la pestaña en vez de descargarlo.
  const descarga = page.waitForEvent("download", { timeout: 10_000 }).then(() => "descarga").catch(() => "abre en la pestaña");
  await m.clic(enlace);
  testInfo.annotations.push({ type: "resultado", description: await descarga });

  m.resultado(testInfo, "c-ingeniero-video-km");
});
