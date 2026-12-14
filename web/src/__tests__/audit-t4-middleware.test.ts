// Auditoría 2026-12-10 — Tanda 4, M-17: faltaba un test del middleware de sesión.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getUser } }),
}));
vi.mock("@/lib/supabase/env", () => ({ isSupabaseConfigured: () => true }));

import { config, middleware } from "@/middleware";

function req(path: string) {
  return new NextRequest(new URL(path, "http://localhost:3000"));
}

beforeEach(() => {
  getUser.mockReset();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54521";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
});

describe("middleware de sesión", () => {
  it.each([
    "/panel",
    "/relevamientos/nuevo",
    "/rutas",
    "/demarcacion",
    "/informes/123",
    "/admin/licencias",
  ])("sin sesión, %s redirige a /login", async (path) => {
    getUser.mockResolvedValue({ data: { user: null } });
    const res = await middleware(req(path));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
  });

  it("sin sesión, /verificar y /login siguen públicos", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    for (const path of ["/verificar", "/login"]) {
      const res = await middleware(req(path));
      expect(res.headers.get("location")).toBeNull();
    }
  });

  it("con sesión, /login redirige al panel y /panel pasa", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    const toPanel = await middleware(req("/login"));
    expect(new URL(toPanel.headers.get("location")!).pathname).toBe("/panel");
    const panel = await middleware(req("/panel"));
    expect(panel.headers.get("location")).toBeNull();
  });

  it("el matcher no excluye las rutas de admin ni la API de informes", () => {
    const re = new RegExp(`^${config.matcher[0]}$`);
    expect(re.test("/admin/licencias")).toBe(true);
    expect(re.test("/api/reports/1/pdf")).toBe(true);
    expect(re.test("/api/health")).toBe(false);
  });
});
