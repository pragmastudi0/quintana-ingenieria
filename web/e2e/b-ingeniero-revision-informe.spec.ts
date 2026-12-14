import { expect, test } from "@playwright/test";
import { crearEscenarioRevision, decisionesDe, DETERIOROS, RUTA_E2E } from "./support/datos";
import { Medicion } from "./support/medicion";
import { irA } from "./support/navegacion";
import { ingresar } from "./support/sesion";

/**
 * Recorrido b) Ingeniero: revisa 10 deterioros (los 6 de confianza alta con la grilla, de un
 * clic; los 4 restantes uno por uno con Confirmar/Descartar) y arma un borrador de informe.
 */
test("ingeniero: revisar 10 deterioros (grilla y ✓/✗) y armar un borrador de informe", async ({ page }, testInfo) => {
  const { surveyId } = await crearEscenarioRevision();
  await ingresar(page, "ingeniero");
  const m = new Medicion(page);
  const main = page.getByRole("main");
  const total = DETERIOROS.alta + DETERIOROS.baja;

  // El contador del menú cuenta lo mismo que la bandeja (no los análisis cancelados).
  await expect(page.locator(`a[aria-label="Revisión, ${total} pendientes"]`).first()).toBeAttached();
  await m.clic(main.getByRole("link", { name: "Revisar", exact: true }));
  await expect(main.getByRole("status").filter({ hasText: `${total} deterioros para revisar` })).toBeVisible();

  // Grilla: los de confianza alta vienen marcados; se confirman de un clic.
  await m.clic(main.getByRole("button", { name: `Confirmar las ${DETERIOROS.alta} marcadas` }));
  await expect(main.getByRole("status").filter({ hasText: `${DETERIOROS.baja} deterioros para revisar` })).toBeVisible();

  // Uno por uno: 3 confirmados y 1 descartado.
  await m.clic(main.getByRole("tab", { name: /^Media/ }));
  const decisiones = ["Confirmar", "Confirmar", "Confirmar", "Descartar"] as const;
  for (const [i, d] of decisiones.entries()) {
    await expect(main.getByText(`${i} de ${DETERIOROS.baja}`)).toBeVisible();
    await m.clic(main.getByRole("button", { name: new RegExp(`^${d}`) }));
  }
  await expect(main.getByRole("status").filter({ hasText: /^0 deterioros|Estás al día/ }).or(main.getByText("Estás al día"))).toBeVisible();

  await expect.poll(() => decisionesDe(surveyId)).toEqual({ confirmado: total - 1, rechazado: 1 });

  // Borrador de informe
  await irA(m, page, "Informes");
  await expect(page.getByRole("heading", { name: "Nuevo borrador de informe defendible" })).toBeVisible();
  const titulo = `Informe E2E ${surveyId.slice(0, 8)}`;
  await m.escribir(main.getByPlaceholder("Ej: Estado del soporte pavimento – RP 34"), titulo);
  await m.escribir(main.getByPlaceholder("Ej: Dirección Provincial de Vialidad de Córdoba"), "Comitente de prueba E2E");
  await m.clic(main.getByRole("button", { name: "Crear borrador" }));
  await expect(page.getByText(titulo).first()).toBeVisible();
  await expect(page.getByText(/borrador/i).first()).toBeVisible();
  await expect(page.getByText(RUTA_E2E.code).first()).toBeVisible();

  const r = m.resultado(testInfo, "b-ingeniero-revision-informe");
  testInfo.annotations.push({ type: "medición", description: `${r.clics} clics · ${r.campos} campos · ${r.pantallas} pantallas` });
});
