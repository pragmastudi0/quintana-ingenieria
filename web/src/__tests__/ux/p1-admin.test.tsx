// Rediseño UX, parte 1: Administración (usuarios y modelos en solo lectura; §7.1 y §7.2).
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MembersTable } from "@/components/admin/MembersTable";
import { ModelsTable } from "@/components/admin/ModelsTable";

const redirect = vi.fn((url: string) => {
  throw new Error(`REDIRECT ${url}`);
});
vi.mock("next/navigation", () => ({ redirect: (u: string) => redirect(u), useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => cleanup());

describe("usuarios (solo lectura)", () => {
  it("lista miembros con su rol en palabras y sin botones de edición", () => {
    render(
      <MembersTable
        currentUserId="u1"
        currentEmail="ana@x.test"
        members={[
          { user_id: "u1", role: "admin", created_at: "2026-12-01T10:00:00Z" },
          { user_id: "u2", role: "client_reader", created_at: "2026-12-02T10:00:00Z" },
        ]}
      />,
    );
    const table = screen.getByRole("table", { name: "Usuarios de la empresa" });
    expect(within(table).getByText("Administrador")).toBeInTheDocument();
    expect(within(table).getByText("Lector del comitente")).toBeInTheDocument();
    expect(within(table).getByText(/ana@x\.test \(vos\)/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/invitar usuarios y cambiar roles/i)).toBeInTheDocument();
  });
});

describe("modelos (solo lectura)", () => {
  it("muestra cada modelo usado con su licencia en palabras", () => {
    render(
      <ModelsTable
        models={[
          { model_name: "rfdetr-small-rdd2022", model_version: "v0.1.0", license_status: "internal_review", runs: 3, last_used: "2026-12-10T12:00:00Z" },
          { model_name: "rfdetr-small-rdd2022", model_version: "v0.0.9", license_status: "verified", runs: 1, last_used: "2026-11-10T12:00:00Z" },
        ]}
      />,
    );
    const table = screen.getByRole("table", { name: "Modelos de detección" });
    expect(within(table).getByText("Licencia en revisión")).toBeInTheDocument();
    expect(within(table).getByText("Licencia aprobada")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("direcciones viejas", () => {
  it("/admin/licencias redirige a Modelos y licencias", async () => {
    const mod = await import("@/app/(app)/admin/licencias/page");
    expect(() => mod.default()).toThrow("REDIRECT /admin/modelos");
  });
});
