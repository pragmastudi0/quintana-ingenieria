// Rediseño UX, parte 4: ficha de un relevamiento con pestañas.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SurveyResultsWorkspace } from "@/components/SurveyResultsWorkspace";
import { SurveyTabs } from "@/components/survey/SurveyTabs";
import { SurveyUploadWorkspace } from "@/components/SurveyUploadWorkspace";
import type { ExistingRunRow } from "@/components/ProcessingRunsPanel";
import type { ObservationMapRow } from "@/lib/export";

const mockRpc = vi.fn();
const replace = vi.fn();
const push = vi.fn();
const redirect = vi.fn((u: string) => {
  throw new Error(`REDIRECT ${u}`);
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, refresh: vi.fn() }),
  usePathname: () => "/relevamientos/s1",
  redirect: (u: string) => redirect(u),
}));
vi.mock("maplibre-gl", () => {
  const Map = class {
    addControl = vi.fn(); on = vi.fn(); remove = vi.fn(); isStyleLoaded = () => false; getSource = vi.fn(); easeTo = vi.fn(); fitBounds = vi.fn(); getCanvas = () => ({ style: { cursor: "" } });
  };
  return { Map, NavigationControl: class {}, LngLatBounds: class { extend = vi.fn(); }, setWorkerUrl: vi.fn(), default: { Map, NavigationControl: class {}, LngLatBounds: class { extend = vi.fn(); }, setWorkerUrl: vi.fn() } };
});
vi.mock("@/lib/supabase/env", () => ({ getSupabaseEnv: () => ({ url: "http://127.0.0.1:54521", anonKey: "a" }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u" } } }), getSession: async () => ({ data: { session: null } }) },
    rpc: mockRpc,
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null }), createSignedUrls: async () => ({ data: [] }) }) },
    from: () => ({
      select: () => ({ eq: () => ({ order: async () => ({ data: [] }) }), in: () => ({ order: async () => ({ data: [] }) }) }),
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockRpc.mockResolvedValue({ data: null, error: null });
});
afterEach(() => cleanup());

const RUN: ExistingRunRow = {
  id: "run-1", video_id: "vid-1", pipeline_version: "1.0", model_name: "rfdetr", model_version: "0.1.0", is_simulated: false,
  license_status: "internal_review", status: "revision_pendiente", detections_count: 3,
  started_at: "2026-12-10T12:00:00Z", completed_at: "2026-12-10T12:20:00Z", created_at: "2026-12-10T12:00:00Z",
};
const VIDEO = {
  id: "vid-1", chapter_index: 1, recording_group_id: null, original_filename: "IMG_0001.MOV", file_size_bytes: 1.8 * 1024 ** 3,
  sha256: "a".repeat(64), duration_seconds: 256, width: 1920, height: 1080, storage_path: "o/s/v/IMG_0001.MOV",
  upload_status: "uploaded", recorded_at: "2026-12-10T12:00:00Z", codec: "hevc", created_at: "2026-12-10T09:14:00Z",
};
const INFO = { routeId: "r1", routeLabel: "E96 · Altas Cumbres", direction: "ascendente" as const, surveyDate: "2026-12-10" };

function upload(props: Partial<Parameters<typeof SurveyUploadWorkspace>[0]> = {}) {
  return render(
    <SurveyUploadWorkspace orgId="o" surveyId="s1" initialVideos={[VIDEO]} initialRuns={[RUN]} routes={[]} surveyInfo={INFO}
      initialExternalGpsPath="o/s/gpx/9f552b7c-f532-4349-af91-6342f91f6fb5-e96.gpx" {...props} />,
  );
}

describe("pestañas", () => {
  const panes = {
    resumen: <p>contenido resumen</p>, video: <p>contenido video</p>, deterioros: <p>contenido deterioros</p>,
    archivos: <p>contenido archivos</p>, tecnico: <p>contenido técnico</p>,
  };
  it("cinco pestañas; Resumen por defecto; Deterioros con contador", () => {
    render(<SurveyTabs surveyId="s1" initialTab={null} pendingCount={152} panes={panes} />);
    const tabs = screen.getAllByRole("tab").map((t) => t.textContent);
    expect(tabs).toEqual(["Resumen", "Video y mapa", "Deterioros152", "Archivos", "Detalles técnicos"]);
    expect(screen.getByRole("tab", { name: "Resumen" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("contenido resumen");
  });
  it("respeta ?tab= y cambia de pestaña sin recargar", () => {
    const spy = vi.spyOn(window.history, "replaceState");
    render(<SurveyTabs surveyId="s1" initialTab="archivos" pendingCount={0} panes={panes} />);
    expect(screen.getByRole("tabpanel")).toHaveTextContent("contenido archivos");
    fireEvent.click(screen.getByRole("tab", { name: /Deterioros/ }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent("contenido deterioros");
    expect(spy).toHaveBeenCalledWith(null, "", "/relevamientos/s1?tab=deterioros");
  });
});

describe("Resumen", () => {
  const OBS = (id: string, status: string) => ({ id, run_id: "run-1", validation_status: status, chainage_km: 1, confidence: 0.6, effective_class_code: "bache", effective_class_label: "Bache", class_code: "bache", lat: -31.4, lon: -64.1, timestamp_ms: 0, survey_timestamp_ms: 0, bbox: {}, frame_storage_path: "f" }) as unknown as ObservationMapRow;
  it("km recorridos, detectados, revisados, pendientes y botón «Revisar deterioros»", () => {
    const onNavigateTab = vi.fn();
    render(
      <SurveyResultsWorkspace section="summary" onNavigateTab={onNavigateTab} surveyId="s1" routeLabel="E96" runs={[RUN]}
        initialObservations={[OBS("a", "detectado_por_ia"), OBS("b", "confirmado"), OBS("c", "rechazado")]}
        initialValidations={[]} indicatorClasses={[]} canValidate
        trackGeoJson={{ type: "LineString", coordinates: [[-64.1, -31.4], [-64.1, -31.41]] }} />,
    );
    const stats = screen.getByRole("list", { name: "Resumen del relevamiento" });
    expect(within(stats).getByText("1,1 km")).toBeInTheDocument();
    expect(within(stats).getByText("3")).toBeInTheDocument();
    expect(within(stats).getByText("2")).toBeInTheDocument();
    expect(within(stats).getByText("1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Revisar deterioros" }));
    expect(onNavigateTab).toHaveBeenCalledWith("deterioros");
    expect(screen.queryByTestId("results-map-container")).toBeNull();
  });
  it("el estado del procesamiento y los avisos, sin el video con kilometraje (va en Archivos)", () => {
    upload({ section: "resumen" });
    expect(screen.getByTestId("operator-progress")).toBeInTheDocument();
    expect(screen.queryByText(/video rotulado|Video con kilometraje/i)).toBeNull();
    expect(screen.queryByText("Detalles técnicos")).toBeNull();
    expect(screen.queryByTestId("wizard-step")).toBeNull();
  });
});

describe("Video y mapa / Deterioros", () => {
  const OBS = [{ id: "a", run_id: "run-1", validation_status: "detectado_por_ia", chainage_km: 1, confidence: 0.6, effective_class_code: "bache", effective_class_label: "Bache", class_code: "bache", lat: -31.4, lon: -64.1, timestamp_ms: 0, survey_timestamp_ms: 0, bbox: { x1: 1, y1: 1, x2: 2, y2: 2 }, frame_storage_path: "f", frame_width: 10, frame_height: 10 }] as unknown as ObservationMapRow[];
  const common = { surveyId: "s1", routeLabel: "E96", runs: [RUN], initialObservations: OBS, initialValidations: [], indicatorClasses: [{ code: "bache", label_es: "Bache" }], trackGeoJson: null, canValidate: true, videoUrl: "https://x.invalid/v.mp4" };
  it("Video y mapa: reproductor y mapa, sin bandejas de revisión", () => {
    render(<SurveyResultsWorkspace section="video" {...common} />);
    expect(screen.getByTestId("results-map-container")).toBeInTheDocument();
    expect(document.querySelector("video")).not.toBeNull();
    expect(screen.queryByRole("tablist", { name: "Bandejas" })).toBeNull();
  });
  it("Deterioros: bandejas, filtros y lista, sin reproductor", () => {
    render(<SurveyResultsWorkspace section="deterioros" {...common} />);
    expect(screen.getByRole("tablist", { name: "Bandejas" })).toBeInTheDocument();
    expect(screen.getByLabelText("Filtrar por clase")).toBeInTheDocument();
    expect(document.querySelector("video[data-testid='overlay-video']")).toBeNull();
  });
  it("Archivos: descargas de la planilla y del mapa de deterioros", () => {
    render(<SurveyResultsWorkspace section="export" {...common} />);
    expect(screen.getByRole("button", { name: /planilla/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /mapa/i })).toBeInTheDocument();
    expect(screen.queryByTestId("results-map-container")).toBeNull();
  });
});

describe("Archivos", () => {
  it("video original, GPX y video con kilometraje con nombre, tamaño y fecha", () => {
    upload({ section: "archivos", videoDownloadUrls: { "vid-1": "https://x.invalid/orig" }, gpxDownloadUrl: "https://x.invalid/gpx" });
    const list = screen.getByRole("list", { name: "Archivos del relevamiento" });
    expect(within(list).getByText("IMG_0001.MOV")).toBeInTheDocument();
    expect(within(list).getByText(/1,8 GB/)).toBeInTheDocument();
    expect(within(list).getByText(/10\/12\/2026/)).toBeInTheDocument();
    expect(within(list).getByRole("link", { name: "Descargar IMG_0001.MOV" })).toHaveAttribute("href", "https://x.invalid/orig");
    expect(within(list).getByText("e96.gpx")).toBeInTheDocument();
    expect(within(list).getByRole("link", { name: "Descargar e96.gpx" })).toHaveAttribute("href", "https://x.invalid/gpx");
    expect(within(list).getByText("Video con kilometraje")).toBeInTheDocument();
  });
  it("si no existe el video con kilometraje, se puede generar", async () => {
    upload({ section: "archivos" });
    fireEvent.click(screen.getByRole("button", { name: "Generar" }));
    await vi.waitFor(() => expect(mockRpc).toHaveBeenCalledWith("request_labeled_video", { p_run_id: "run-1" }));
  });
  it("si existe, se descarga", () => {
    upload({
      section: "archivos",
      initialDerivatives: [{ id: "d1", run_id: "run-1", derivative_type: "labeled_1080p_h264", signed_url: "https://x.invalid/km", file_size_bytes: 410 * 1024 ** 2, created_at: "2026-12-10T15:02:00Z" } as never],
    });
    expect(screen.getByRole("link", { name: "Descargar Video con kilometraje" })).toHaveAttribute("href", "https://x.invalid/km");
    expect(screen.getByText(/410 MB/)).toBeInTheDocument();
  });
});

describe("Detalles técnicos", () => {
  it("cerrada por defecto", () => {
    upload({ section: "tecnico" });
    expect(screen.getByText("Detalles técnicos").closest("details")).not.toHaveAttribute("open");
  });
  it("abierta para admin", () => {
    upload({ section: "tecnico", isAdmin: true });
    expect(screen.getByText("Detalles técnicos").closest("details")).toHaveAttribute("open");
  });
});

describe("asistente dentro de la ficha", () => {
  it("al procesar vuelve a la ficha en Resumen", async () => {
    mockRpc.mockResolvedValue({ data: [{ run_id: "run-2" }], error: null });
    upload({ section: "wizard", initialStep: 4, initialRuns: [] });
    fireEvent.click(screen.getByRole("button", { name: "Procesar" }));
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/relevamientos/s1?tab=resumen"));
  });
});

describe("dirección vieja", () => {
  it("/relevamientos/[id]/resultados redirige a la pestaña Deterioros", async () => {
    const mod = await import("@/app/(app)/relevamientos/[id]/resultados/page");
    await expect(mod.default({ params: Promise.resolve({ id: "s1" }) })).rejects.toThrow("REDIRECT /relevamientos/s1?tab=deterioros");
  });
});

describe("la página de servidor no llama funciones de módulos de cliente", () => {
  it("parseSurveyTab vive en un módulo común, no en el componente de cliente", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const page = readFileSync(path.join(__dirname, "../../app/(app)/relevamientos/[id]/page.tsx"), "utf8");
    expect(page).toMatch(/import \{[^}]*parseSurveyTab[^}]*\} from "@\/lib\/survey-tabs"/);
    const lib = readFileSync(path.join(__dirname, "../../lib/survey-tabs.ts"), "utf8");
    expect(lib).not.toMatch(/^\s*["']use client["']/);
  });
});
