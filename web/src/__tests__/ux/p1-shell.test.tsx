// Rediseño UX, parte 1: barra lateral, barra inferior y foco visible.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppNav } from "@/components/shell/AppNav";

vi.mock("next/navigation", () => ({ usePathname: () => "/relevamientos/abc", useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { signOut: vi.fn() } }) }));
afterEach(() => cleanup());

const base = { userLabel: "ana@x.test", roleLabel: "Ingeniero", orgName: "Org", memberships: [], activeOrgId: null };

describe("navegación de la aplicación", () => {
  it("marca la sección actual y muestra el contador de pendientes", () => {
    render(<AppNav role="validator" pendingCount={152} {...base} />);
    const side = screen.getByRole("navigation", { name: "Principal" });
    const current = within(side).getByRole("link", { current: "page" });
    expect(current).toHaveAccessibleName(/Relevamientos/);
    expect(within(side).getByRole("link", { name: /Revisión.*152 pendientes/ })).toHaveAttribute("href", "/revision");
  });

  it("admin ve Administración; operador no", () => {
    const { unmount } = render(<AppNav role="admin" pendingCount={0} {...base} />);
    expect(screen.getAllByText("Administración").length).toBeGreaterThan(0);
    unmount();
    render(<AppNav role="operator" pendingCount={0} {...base} />);
    expect(screen.queryByText("Administración")).toBeNull();
    expect(screen.queryByRole("link", { name: /Revisión/ })).toBeNull();
  });

  it("en el celular, «Más» abre el resto de las secciones", () => {
    render(<AppNav role="validator" pendingCount={3} {...base} />);
    const bottom = screen.getByRole("navigation", { name: "Accesos rápidos" });
    const more = within(bottom).getByRole("button", { name: "Más" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    const sheet = screen.getByRole("dialog", { name: "Más secciones" });
    expect(within(sheet).getByRole("link", { name: "Informes" })).toHaveAttribute("href", "/informes");
    fireEvent.keyDown(sheet, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Más secciones" })).toBeNull();
  });

  it("muestra quién está conectado y permite cerrar sesión", () => {
    render(<AppNav role="validator" pendingCount={0} {...base} />);
    expect(screen.getAllByText("ana@x.test").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Cerrar sesión" }).length).toBeGreaterThan(0);
  });
});
