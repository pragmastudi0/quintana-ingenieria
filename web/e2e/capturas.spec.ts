import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { crearBorradorInforme, crearEscenarioRevision, prepararBase, REPO_ROOT } from "./support/datos";
import { esperarHidratacion, ingresar } from "./support/sesion";

/**
 * Capturas de las pantallas principales en 1440×900, 1024×768 y 390×844, en
 * docs/ux/capturas/<ancho>x<alto>/. Se generan con `pnpm e2e:capturas` (no corren con `pnpm e2e`).
 * JPEG de calidad media y solo lo que entra en la pantalla, para que pesen poco en el repo.
 */
const TAMANOS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
] as const;

type Quien = "operador" | "ingeniero" | "admin" | null;
type Ids = { surveyId: string; routeId: string; reportId: string };
const PANTALLAS: { nombre: string; quien: Quien; url: (ids: Ids) => string }[] = [
  { nombre: "01-ingresar", quien: null, url: () => "/login" },
  { nombre: "02-inicio-operador", quien: "operador", url: () => "/panel" },
  { nombre: "03-nuevo-relevamiento", quien: "operador", url: () => "/relevamientos/nuevo" },
  { nombre: "04-inicio-ingeniero", quien: "ingeniero", url: () => "/panel" },
  { nombre: "05-relevamientos", quien: "ingeniero", url: () => "/relevamientos" },
  { nombre: "06-ficha-resumen", quien: "ingeniero", url: (i) => `/relevamientos/${i.surveyId}` },
  { nombre: "07-ficha-video-y-mapa", quien: "ingeniero", url: (i) => `/relevamientos/${i.surveyId}?tab=video` },
  { nombre: "08-ficha-deterioros", quien: "ingeniero", url: (i) => `/relevamientos/${i.surveyId}?tab=deterioros` },
  { nombre: "09-ficha-archivos", quien: "ingeniero", url: (i) => `/relevamientos/${i.surveyId}?tab=archivos` },
  { nombre: "10-revision", quien: "ingeniero", url: () => "/revision" },
  { nombre: "11-rutas", quien: "ingeniero", url: () => "/rutas" },
  { nombre: "12-ruta-evolucion", quien: "ingeniero", url: (i) => `/rutas/${i.routeId}` },
  { nombre: "13-demarcacion", quien: "ingeniero", url: () => "/demarcacion" },
  { nombre: "14-informes", quien: "ingeniero", url: () => "/informes" },
  { nombre: "15-informe-borrador", quien: "ingeniero", url: (i) => `/informes/${i.reportId}` },
  { nombre: "16-admin-usuarios", quien: "admin", url: () => "/admin/usuarios" },
  { nombre: "17-admin-modelos", quien: "admin", url: () => "/admin/modelos" },
  { nombre: "18-acerca-de", quien: "admin", url: () => "/acerca" },
  { nombre: "19-verificar", quien: "admin", url: () => "/verificar" },
];

let ids: Ids;

test.beforeAll(async () => {
  const { routeId } = await prepararBase();
  const { surveyId } = await crearEscenarioRevision();
  const reportId = await crearBorradorInforme("Estado del pavimento – tramo de prueba");
  ids = { surveyId, routeId, reportId };
});

async function esperarPantalla(page: Page) {
  await page.waitForLoadState("load");
  await esperarHidratacion(page, "main, body");
  // Mapas, fotogramas y fuentes terminan de cargar después del HTML.
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready);
  // El botón de herramientas de Next solo existe en desarrollo: no es parte de la interfaz.
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await page.waitForTimeout(800);
}

for (const tamano of TAMANOS) {
  const carpeta = path.join(REPO_ROOT, "docs/ux/capturas", `${tamano.width}x${tamano.height}`);
  test.describe(`${tamano.width}x${tamano.height}`, () => {
    test.use({ viewport: tamano, isMobile: tamano.width < 500, hasTouch: tamano.width < 500 });

    for (const quien of ["operador", "ingeniero", "admin", null] as const) {
      const lista = PANTALLAS.filter((p) => p.quien === quien);
      test(`pantallas de ${quien ?? "ingreso"}`, async ({ page }) => {
        mkdirSync(carpeta, { recursive: true });
        if (quien) await ingresar(page, quien);
        for (const p of lista) {
          await page.goto(p.url(ids));
          await esperarPantalla(page);
          await expect(page.locator("h1").first()).toBeVisible();
          await page.screenshot({ path: path.join(carpeta, `${p.nombre}.jpg`), type: "jpeg", quality: 60 });
        }
      });
    }
  });
}
