/**
 * Medición de esfuerzo de un recorrido: clics, campos escritos y pantallas.
 *
 * - Clic: cada acción del usuario con el mouse o el dedo (botón, enlace, pestaña, casilla,
 *   opción de una lista y elegir un archivo). Se cuentan solo las acciones hechas con los
 *   métodos de esta clase, que son las que el test hace en nombre del usuario.
 * - Campo escrito: cada campo de texto que el usuario completa (se cuenta aparte: no es un clic).
 * - Pantalla: cada dirección distinta (ruta + parámetros) que muestra el navegador, en orden,
 *   sin repetir la misma dos veces seguidas. Incluye la pantalla de partida.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";

export type ResultadoMedicion = {
  version: string;
  dispositivo: string;
  recorrido: string;
  clics: number;
  campos: number;
  pantallas: number;
  direcciones: string[];
  /** Direcciones fuera de la app a las que llevó un clic (no cuentan como pantalla). */
  salidas: string[];
};

export class Medicion {
  clics = 0;
  campos = 0;
  private direcciones: string[] = [];
  private salidas: string[] = [];
  private origen: string | null = null;

  constructor(private readonly page: Page) {
    this.registrar(page.url());
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) this.registrar(frame.url());
    });
  }

  private registrar(url: string) {
    if (!url || url === "about:blank") return;
    const u = new URL(url);
    // Solo pantallas de la app: si un enlace lleva a otro sitio (por ejemplo, el Storage),
    // se anota aparte en salidas y no cuenta como pantalla.
    const origen = this.origen ?? (this.origen = u.origin);
    if (u.origin !== origen) {
      this.salidas.push(u.origin + u.pathname);
      return;
    }
    const clave = decodeURIComponent(u.pathname + u.search);
    if (this.direcciones[this.direcciones.length - 1] !== clave) this.direcciones.push(clave);
  }

  /** Empieza a contar desde la pantalla actual (después del ingreso). */
  reiniciar() {
    this.clics = 0;
    this.campos = 0;
    this.direcciones = [];
    this.salidas = [];
    this.registrar(this.page.url());
  }

  async clic(locator: Locator) {
    await locator.click();
    this.clics++;
  }

  async marcar(locator: Locator) {
    await locator.check();
    this.clics++;
  }

  async elegir(locator: Locator, valor: string | { label: string } | { value: string }) {
    await locator.selectOption(valor);
    this.clics++;
  }

  async escribir(locator: Locator, texto: string) {
    await locator.fill(texto);
    this.campos++;
  }

  /** Un gesto que no es un clic sobre un control (por ejemplo, frenar el video en un instante). */
  async gesto(accion: () => Promise<unknown>) {
    await accion();
    this.clics++;
  }

  /** Elegir un archivo en el selector del sistema cuenta como un clic. */
  async archivo(locator: Locator, archivos: string | string[]) {
    await locator.setInputFiles(archivos);
    this.clics++;
  }

  resultado(testInfo: TestInfo, recorrido: string): ResultadoMedicion {
    const r: ResultadoMedicion = {
      version: process.env.E2E_VERSION ?? "rama",
      dispositivo: testInfo.project.name,
      recorrido,
      clics: this.clics,
      campos: this.campos,
      pantallas: this.direcciones.length,
      direcciones: [...this.direcciones],
      salidas: [...this.salidas],
    };
    // Fuera de web/ por la misma razón que outputDir (ver playwright.config.ts).
    const dir = process.env.E2E_MEDICIONES_DIR ?? path.join(os.tmpdir(), "vial-e2e-mediciones");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${r.version}__${r.dispositivo}__${recorrido}.json`), JSON.stringify(r, null, 2));
    return r;
  }
}
