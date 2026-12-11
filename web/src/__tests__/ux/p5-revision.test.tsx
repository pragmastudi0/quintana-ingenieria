// Rediseño UX, parte 5: bandeja global de Revisión.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GlobalReview, type ReviewSurvey } from "@/components/review/GlobalReview";
import type { ObservationMapRow } from "@/lib/export";
import { DEFAULT_TIERS } from "@/lib/review";

const mockRpc = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }) }));
const obsQuery = vi.fn();
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    rpc: mockRpc,
    storage: { from: () => ({ createSignedUrls: async () => ({ data: [] }) }) },
    from: () => ({ select: () => ({ in: () => ({ eq: obsQuery }) }) }),
  }),
}));

function obs(id: string, survey: string, run: string, km: number, cls: string, conf: number): ObservationMapRow {
  return {
    id, survey_id: survey, run_id: run, video_id: "v", frame_id: "f", detection_index: 0, org_id: "o",
    indicator_group: "baches", class_code: cls, class_label: cls, effective_class_code: cls, effective_class_label: cls === "bache" ? "Bache" : "Fisura",
    proposed_severity: null, effective_severity: null, confidence: conf, bbox: { x: 1, y: 1, w: 2, h: 2 }, metrics: {},
    chainage_km: km, chainage_is_estimated: true, position_confidence: "B", observed_at: "2026-12-10T12:00:00Z",
    model_name: "rfdetr", model_version: "1", created_at: "2026-12-10T12:00:00Z", is_simulated: false, license_status: "internal_review",
    validation_status: "detectado_por_ia", technical_note: null, validated_by: null, validated_at: null,
    frame_storage_path: `p/${id}.jpg`, frame_width: 10, frame_height: 10, timestamp_ms: km * 1000, survey_timestamp_ms: km * 1000, lat: -31, lon: -64,
  } as unknown as ObservationMapRow;
}

const SURVEYS: ReviewSurvey[] = [
  { id: "s1", runId: "r1", routeId: "e96", routeLabel: "E96 · Altas Cumbres", date: "2026-12-10", direction: "ascendente" },
  { id: "s2", runId: "r2", routeId: "rp5", routeLabel: "RP5 · Alta Gracia", date: "2026-12-08", direction: "descendente" },
];
const ITEMS = [
  obs("a", "s1", "r1", 3.9, "bache", 0.95),
  obs("b", "s1", "r1", 4.2, "fisura", 0.5),
  obs("c", "s1", "r1", 5.1, "bache", 0.3),
  obs("d", "s2", "r2", 12.0, "bache", 0.9),
];
const CLASSES = [{ code: "bache", label_es: "Bache" }, { code: "fisura", label_es: "Fisura" }];

function renderTray(items = ITEMS, initialSurveyId: string | null = null) {
  return render(<GlobalReview initialItems={items} surveys={SURVEYS} classes={CLASSES} tiers={DEFAULT_TIERS} videoUrls={{}} initialSurveyId={initialSurveyId} />);
}
// La grilla habilita «Confirmar» recién al ver el final: IntersectionObserver controlable.
let ioCallbacks: Array<(e: Array<{ isIntersecting: boolean }>) => void> = [];
class FakeIO {
  constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) {
    ioCallbacks.push(cb);
  }
  observe() {}
  disconnect() {}
  unobserve() {}
}
const count = () => screen.getByRole("status").textContent;

beforeEach(() => {
  vi.clearAllMocks();
  ioCallbacks = [];
  vi.stubGlobal("IntersectionObserver", FakeIO);
  mockRpc.mockResolvedValue({ data: null, error: null });
  obsQuery.mockResolvedValue({ data: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("bandeja global de Revisión", () => {
  it("muestra todos los pendientes de la empresa y los filtros", () => {
    renderTray();
    expect(count()).toBe("4 deterioros para revisar");
    for (const l of ["Ruta", "Relevamiento", "Desde (km)", "Hasta (km)", "Clase", "Confianza mínima"]) {
      expect(screen.getByLabelText(new RegExp(`^${l.replace(/[()]/g, "\\$&")}`))).toBeInTheDocument();
    }
  });
  it("filtra por ruta, progresiva, clase y confianza", () => {
    renderTray();
    fireEvent.change(screen.getByLabelText("Ruta"), { target: { value: "e96" } });
    expect(count()).toBe("3 deterioros para revisar");
    fireEvent.change(screen.getByLabelText("Desde (km)"), { target: { value: "4" } });
    expect(count()).toBe("2 deterioros para revisar");
    fireEvent.change(screen.getByLabelText("Clase"), { target: { value: "bache" } });
    expect(count()).toBe("1 deterioro para revisar");
    fireEvent.change(screen.getByLabelText(/^Confianza mínima/), { target: { value: "50" } });
    expect(count()).toBe("0 deterioros para revisar");
  });
  it("con varias rutas mezcladas no ofrece Zonas, franja de km ni Cerrar revisión", () => {
    renderTray();
    const tabs = within(screen.getByRole("tablist", { name: "Bandejas" })).getAllByRole("tab").map((t) => t.textContent);
    expect(tabs.join(" ")).not.toMatch(/Zonas/);
    expect(screen.queryByLabelText(/^Kilómetro /)).toBeNull();
    expect(screen.queryByRole("button", { name: "Cerrar revisión" })).toBeNull();
  });
  it("con un relevamiento elegido vuelven Zonas y la franja de km", () => {
    renderTray(ITEMS, "s1");
    expect(count()).toBe("3 deterioros para revisar");
    expect(within(screen.getByRole("tablist", { name: "Bandejas" })).getByRole("tab", { name: /Zonas/ })).toBeInTheDocument();
    expect(screen.getAllByLabelText(/^Kilómetro /).length).toBeGreaterThan(0);
  });
  it("confirma de un clic con la misma función que la ficha y vuelve a leer la bandeja", async () => {
    renderTray([obs("a", "s1", "r1", 3.9, "bache", 0.95)]);
    act(() => ioCallbacks.forEach((cb) => cb([{ isIntersecting: true }])));
    fireEvent.click(screen.getByRole("button", { name: /Confirmar las 1 marcadas/ }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith("confirm_observations_grid", { p_observation_ids: ["a"], p_validated_severity: null }));
    await waitFor(() => expect(count()).toBe("0 deterioros para revisar"));
  });
  it("sin pendientes: «Estás al día» con acción", () => {
    renderTray([]);
    expect(screen.getByText("Estás al día")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver relevamientos" })).toHaveAttribute("href", "/relevamientos");
  });
});
