import type { Page } from "@playwright/test";
import type { Medicion } from "./medicion";

const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Va a una sección del menú como lo haría el usuario: en escritorio desde la barra lateral;
 * en el celular desde la barra inferior o, si la sección no está ahí, desde «Más».
 */
export async function irA(m: Medicion, page: Page, seccion: string) {
  const antes = page.url();
  await clicEnMenu(m, page, seccion);
  await page.waitForURL((u) => u.href !== antes);
  await page.waitForLoadState("load");
}

async function clicEnMenu(m: Medicion, page: Page, seccion: string) {
  const nombre = new RegExp(`^${escapar(seccion)}(,|$)`);
  const lateral = page.getByRole("navigation", { name: "Principal" }).getByRole("link", { name: nombre });
  if (await lateral.isVisible()) return m.clic(lateral);
  const inferior = page.getByRole("navigation", { name: "Accesos rápidos" }).getByRole("link", { name: nombre });
  if (await inferior.isVisible()) return m.clic(inferior);
  await m.clic(page.getByRole("navigation", { name: "Accesos rápidos" }).getByRole("button", { name: "Más" }));
  await m.clic(page.getByRole("dialog", { name: "Más secciones" }).getByRole("link", { name: nombre }));
}
