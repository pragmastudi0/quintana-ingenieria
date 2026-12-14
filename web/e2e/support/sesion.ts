import type { Page } from "@playwright/test";
import { USUARIOS } from "./datos";

/** Espera a que React haya tomado el elemento (antes, un clic no hace nada o recarga la página). */
export async function esperarHidratacion(page: Page, selector: string) {
  await page.waitForFunction(
    (sel) => {
      const el = document.querySelector(sel);
      return !!el && Object.keys(el).some((k) => k.startsWith("__reactFiber") || k.startsWith("__reactProps"));
    },
    selector,
  );
}

/** Ingresa con un usuario del seed y espera la primera pantalla de la app. */
export async function ingresar(page: Page, quien: keyof typeof USUARIOS) {
  const u = USUARIOS[quien];
  await page.goto("/login");
  await esperarHidratacion(page, "button[type=submit]");
  await page.locator("#email").fill(u.email);
  await page.locator("#password").fill(u.password);
  await page.locator("button[type=submit]").click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await page.waitForLoadState("load");
}
