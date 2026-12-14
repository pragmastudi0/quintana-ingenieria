// Rediseño UX, parte 1: la nueva bandeja de Revisión exige sesión; «Acerca de» es pública.
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser } }) }));
vi.mock("@/lib/supabase/env", () => ({ isSupabaseConfigured: () => true }));
import { middleware } from "@/middleware";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54521";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
const req = (p: string) => new NextRequest(new URL(p, "http://localhost:3000"));

describe("middleware y pantallas nuevas", () => {
  it("sin sesión, /revision va a /login", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    const res = await middleware(req("/revision"));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
  });
  it("sin sesión, /acerca es pública", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    const res = await middleware(req("/acerca"));
    expect(res.headers.get("location")).toBeNull();
  });
});
