// Rediseño UX, parte 6: rutas con pestañas y el resto de las pantallas con el sistema nuevo.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LinkTabs } from "@/components/ui/LinkTabs";

const redirect = vi.fn((u: string) => {
  throw new Error(`REDIRECT ${u}`);
});
vi.mock("next/navigation", () => ({ redirect: (u: string) => redirect(u), useRouter: () => ({ push: vi.fn() }) }));
afterEach(() => cleanup());

const APP = path.join(__dirname, "../../app");
const COMPONENTS = path.join(__dirname, "../../components");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".tsx") ? [p] : [];
  });
}

describe("rutas: Evolución y Eje y mojones en una sola ficha", () => {
  it("pestañas como enlaces, con la actual marcada", () => {
    render(
      <LinkTabs
        label="Secciones de la ruta"
        current="eje"
        items={[
          { value: "evolucion", label: "Evolución", href: "/rutas/r1?tab=evolucion" },
          { value: "eje", label: "Eje y mojones", href: "/rutas/r1?tab=eje" },
        ]}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Secciones de la ruta" });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Eje y mojones" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Evolución" })).not.toHaveAttribute("aria-current");
  });
  it("/rutas/[id]/linea-tiempo redirige a la pestaña Evolución conservando el sentido", async () => {
    const mod = await import("@/app/(app)/rutas/[id]/linea-tiempo/page");
    await expect(
      mod.default({ params: Promise.resolve({ id: "r1" }), searchParams: Promise.resolve({ sentido: "descendente" }) }),
    ).rejects.toThrow("REDIRECT /rutas/r1?tab=evolucion&sentido=descendente");
  });
  it("ningún enlace apunta a la dirección vieja de la línea de tiempo", () => {
    const offenders = [...walk(APP), ...walk(COMPONENTS)]
      .filter((f) => !f.includes(`linea-tiempo${path.sep}page.tsx`))
      .filter((f) => /\/linea-tiempo/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});

describe("todas las pantallas usan el marco común", () => {
  const pages = walk(APP).filter((f) => f.endsWith(`${path.sep}page.tsx`));
  it.each(pages.map((p) => [path.relative(APP, p), p]))("%s sin encabezado propio ni «Volver al panel»", (_rel, file) => {
    const src = readFileSync(file, "utf8");
    expect(src).not.toMatch(/Volver al panel/);
    expect(src).not.toMatch(/min-h-screen bg-\[#F8F7F4\]/);
    expect(src).not.toMatch(/<header className="border-b/);
  });
  it("Verificar un archivo está dentro del marco (menú lateral si hay sesión)", () => {
    expect(existsSync(path.join(APP, "(app)/verificar/page.tsx"))).toBe(true);
    expect(existsSync(path.join(APP, "verificar/page.tsx"))).toBe(false);
  });
  it.each([
    "(app)/demarcacion/page.tsx",
    "(app)/informes/page.tsx",
    "(app)/informes/[id]/page.tsx",
    "(app)/relevamientos/page.tsx",
    "(app)/rutas/page.tsx",
    "(app)/rutas/[id]/page.tsx",
  ])("%s usa PageHeader", (rel) => {
    expect(readFileSync(path.join(APP, rel), "utf8")).toMatch(/<PageHeader/);
  });
});
