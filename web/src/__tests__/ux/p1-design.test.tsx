// Rediseño UX, parte 1: tokens (contraste AA), tipografías propias y componentes base.
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { StatusChip } from "@/components/ui/StatusChip";
import { Tabs } from "@/components/ui/Tabs";

afterEach(() => cleanup());

const css = readFileSync(path.join(__dirname, "../../app/globals.css"), "utf8");
const layout = readFileSync(path.join(__dirname, "../../app/layout.tsx"), "utf8");
function token(name: string): string {
  const m = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`falta el token --${name}`);
  return m[1];
}
function lum(hex: string) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

describe("tokens de diseño", () => {
  it.each([
    ["color-ink", "color-surface"],
    ["color-ink", "color-canvas"],
    ["color-ink-muted", "color-surface"],
    ["color-ink-muted", "color-canvas"],
    ["color-on-primary", "color-primary"],
    ["color-ok", "color-ok-soft"],
    ["color-warn", "color-warn-soft"],
    ["color-danger", "color-danger-soft"],
    ["color-info", "color-info-soft"],
    ["color-primary", "color-surface"],
  ])("%s sobre %s cumple AA (≥ 4,5:1)", (fg, bg) => {
    expect(ratio(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
  });

  it("foco visible en todos los controles", () => {
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--color-focus\)/);
  });

  it("Inter y IBM Plex Mono auto-alojadas (sin servicios externos)", () => {
    expect(layout).toMatch(/@fontsource-variable\/inter/);
    expect(layout).toMatch(/@fontsource\/ibm-plex-mono/);
    expect(css + layout).not.toMatch(/fonts\.googleapis|fonts\.gstatic/);
    expect(css).toMatch(/--font-sans:\s*"Inter Variable"/);
    expect(css).toMatch(/--font-mono:\s*"IBM Plex Mono"/);
  });
});

describe("chips de estado: un único significado por color", () => {
  it.each([
    ["terminado", "ok"], ["confirmado", "ok"],
    ["pendiente", "warn"], ["en_proceso", "warn"],
    ["con_problemas", "danger"], ["descartado", "danger"],
  ] as const)("%s → %s", (status, tone) => {
    render(<StatusChip status={status} />);
    expect(screen.getByTestId("status-chip")).toHaveAttribute("data-tone", tone);
    cleanup();
  });
  it("el chip siempre tiene texto (no solo color)", () => {
    render(<StatusChip status="terminado" />);
    expect(screen.getByTestId("status-chip").textContent).toBe("Terminado");
  });
});

describe("componentes base", () => {
  it("estado vacío con una acción clara", () => {
    render(<EmptyState title="Todavía no cargaste recorridos" actionHref="/relevamientos/nuevo" actionLabel="Nuevo relevamiento" />);
    expect(screen.getByRole("link", { name: "Nuevo relevamiento" })).toHaveAttribute("href", "/relevamientos/nuevo");
  });

  it("pestañas accesibles y navegables con flechas", () => {
    let current = "a";
    const { rerender } = render(
      <Tabs label="Secciones" value={current} onChange={(v) => (current = v)} items={[{ value: "a", label: "Uno" }, { value: "b", label: "Dos" }]} />,
    );
    const tabs = screen.getAllByRole("tab");
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[1]).toHaveAttribute("tabindex", "-1");
    fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
    expect(current).toBe("b");
    rerender(<Tabs label="Secciones" value={current} onChange={(v) => (current = v)} items={[{ value: "a", label: "Uno" }, { value: "b", label: "Dos" }]} />);
    expect(screen.getAllByRole("tab")[1]).toHaveAttribute("aria-selected", "true");
  });

  it("botones con alto táctil mínimo de 44 px", () => {
    render(<Button>Guardar</Button>);
    expect(screen.getByRole("button", { name: "Guardar" }).className).toMatch(/min-h-11/);
  });
});
