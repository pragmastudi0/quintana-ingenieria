// Rediseño UX, parte 3: asistente de nuevo relevamiento (visual, lenguaje, lote y aviso de datos móviles).
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewSurveyForm } from "@/components/NewSurveyForm";
import { SurveyUploadWorkspace } from "@/components/SurveyUploadWorkspace";
import { cellularWarning } from "@/lib/connection";

const redirect = vi.fn((u: string) => {
  throw new Error(`REDIRECT ${u}`);
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  redirect: (u: string) => redirect(u),
}));
vi.mock("@/lib/supabase/env", () => ({ getSupabaseEnv: () => ({ url: "http://127.0.0.1:54521", anonKey: "a" }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u" } } }), getSession: async () => ({ data: { session: { access_token: "t" } } }) },
    from: () => ({
      insert: () => ({ then: (ok: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(ok), select: () => ({ single: async () => ({ data: { id: "s" }, error: null }) }) }),
      update: () => ({ eq: async () => ({ error: null }) }),
      select: () => ({ eq: () => ({ order: async () => ({ data: null }) }) }),
    }),
    rpc: async () => ({ data: [], error: null }),
    storage: { from: () => ({ upload: async () => ({ data: {}, error: null }), createSignedUrl: async () => ({ data: null }) }) },
  }),
}));
vi.mock("@/lib/tus-upload", async (orig) => ({
  ...(await orig<typeof import("@/lib/tus-upload")>()),
  createResumableVideoUpload: () => ({ start: () => new Promise(() => {}), pause: vi.fn(), getUploadUrl: () => null }),
}));

const ROUTES = [{ id: "r1", code: "E96", name: "Altas Cumbres" }];
const GB = 1024 ** 3;

beforeEach(() => {
  Object.defineProperty(navigator, "connection", { value: undefined, configurable: true });
});
afterEach(() => cleanup());

describe("aviso de datos móviles", () => {
  it("con conexión celular y video de más de 500 MB, sugiere Wi-Fi", () => {
    expect(cellularWarning(1.8 * GB, "cellular")).toBe("Este video pesa 1,8 GB. Te conviene subirlo con Wi-Fi.");
  });
  it("no avisa con Wi-Fi, sin dato de conexión o con videos chicos", () => {
    expect(cellularWarning(1.8 * GB, "wifi")).toBeNull();
    expect(cellularWarning(1.8 * GB, undefined)).toBeNull();
    expect(cellularWarning(400 * 1024 ** 2, "cellular")).toBeNull();
  });
  it("en el paso Archivos se muestra sin bloquear la carga", async () => {
    Object.defineProperty(navigator, "connection", { value: { type: "cellular", addEventListener: vi.fn(), removeEventListener: vi.fn() }, configurable: true });
    render(<SurveyUploadWorkspace orgId="o" surveyId="s" initialVideos={[]} initialRuns={[]} routes={ROUTES} initialStep={2} surveyInfo={{ routeId: "r1", routeLabel: "E96", direction: "ascendente", surveyDate: "2026-12-10" }} />);
    const step = screen.getByTestId("wizard-step");
    const video = new File(["v"], "IMG_0002.MOV", { type: "video/quicktime" });
    Object.defineProperty(video, "size", { value: 1.8 * GB });
    fireEvent.change(within(step).getByLabelText(/Seleccionar videos y GPX/i), { target: { files: [video] } });
    await waitFor(() => expect(within(step).getByRole("status")).toHaveTextContent("Este video pesa 1,8 GB. Te conviene subirlo con Wi-Fi."));
    expect(within(step).getByText(/Subiendo/)).toBeInTheDocument();
  });
});

describe("carga en lote dentro de Nuevo relevamiento", () => {
  it("el paso 1 ofrece «Cargar varios a la vez»", () => {
    render(<NewSurveyForm orgId="o" orgName="Org" routes={ROUTES} />);
    expect(screen.getByRole("link", { name: "Cargar varios a la vez" })).toHaveAttribute("href", "/relevamientos/nuevo?lote=1");
  });
  it("/relevamientos/lote redirige a Nuevo relevamiento en modo lote", async () => {
    const mod = await import("@/app/(app)/relevamientos/lote/page");
    expect(() => mod.default()).toThrow("REDIRECT /relevamientos/nuevo?lote=1");
  });
});

describe("el asistente usa solo tokens de diseño", () => {
  const dir = path.join(__dirname, "../../components");
  it.each(["NewSurveyForm.tsx", "survey-wizard/WizardSteps.tsx", "survey-wizard/RouteStepFields.tsx", "survey-wizard/MilestonesStep.tsx", "survey-wizard/OperatorProgressPanel.tsx"])(
    "%s no tiene colores fijos",
    (f) => {
      expect(readFileSync(path.join(dir, f), "utf8")).not.toMatch(/#[0-9A-Fa-f]{6}\b|bg-(red|amber|emerald|slate|sky)-|text-(red|amber|emerald|slate|sky)-/);
    },
  );
});
