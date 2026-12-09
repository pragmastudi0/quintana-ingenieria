import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SurveyResultsWorkspace } from "@/components/SurveyResultsWorkspace";
import type { ObservationMapRow } from "@/lib/export";

const mockRpc = vi.fn();
const mockCreateSignedUrl = vi.fn();
const mockSetWorkerUrl = vi.hoisted(() => vi.fn());

vi.mock("maplibre-gl", () => {
  const Map = class {
    addControl = vi.fn();
    on = vi.fn();
    remove = vi.fn();
    isStyleLoaded = () => false;
    getSource = vi.fn();
    easeTo = vi.fn();
    fitBounds = vi.fn();
    getCanvas = () => ({ style: { cursor: "" } });
  };
  const NavigationControl = class {};
  const LngLatBounds = class {
    extend = vi.fn();
  };
  return {
    Map,
    NavigationControl,
    LngLatBounds,
    setWorkerUrl: mockSetWorkerUrl,
    default: { Map, NavigationControl, LngLatBounds, setWorkerUrl: mockSetWorkerUrl },
  };
});

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    rpc: mockRpc,
    storage: {
      from: () => ({
        createSignedUrl: mockCreateSignedUrl,
      }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          order: async () => ({ data: [] }),
        }),
        in: () => ({
          order: async () => ({ data: [] }),
        }),
      }),
    }),
  }),
}));

afterEach(() => {
  cleanup();
});

const BASE_OBS: ObservationMapRow[] = [
  {
    id: "obs-bache",
    org_id: "org-1",
    survey_id: "srv-1",
    video_id: "vid-1",
    run_id: "run-1",
    frame_id: "frm-2",
    detection_index: 0,
    indicator_group: "baches",
    class_code: "bache",
    class_label: "Bache",
    proposed_severity: "alta",
    confidence: 0.92,
    bbox: { x: 40, y: 80, w: 90, h: 60 },
    metrics: {},
    chainage_km: 12.2,
    chainage_is_estimated: true,
    position_confidence: "B",
    observed_at: "2026-12-09T13:00:10Z",
    model_name: "mock",
    model_version: "0.1.0",
    created_at: "2026-12-09T13:01:00Z",
    is_simulated: true,
    license_status: "simulated",
    validation_status: "detectado_por_ia",
    effective_class_code: "bache",
    effective_class_label: "Bache",
    effective_severity: "alta",
    technical_note: null,
    validated_by: null,
    validated_at: null,
    frame_storage_path: "org-1/srv-1/run-1/frame_2.jpg",
    frame_width: 640,
    frame_height: 480,
    timestamp_ms: 10000,
    survey_timestamp_ms: 10000,
    lat: -31.419,
    lon: -64.188,
  },
  {
    id: "obs-fisura",
    org_id: "org-1",
    survey_id: "srv-1",
    video_id: "vid-1",
    run_id: "run-1",
    frame_id: "frm-1",
    detection_index: 0,
    indicator_group: "fisuras",
    class_code: "fisura_longitudinal",
    class_label: "Fisura longitudinal",
    proposed_severity: "baja",
    confidence: 0.65,
    bbox: { x: 10, y: 20, w: 50, h: 40 },
    metrics: {},
    chainage_km: 12.05,
    chainage_is_estimated: true,
    position_confidence: "B",
    observed_at: "2026-12-09T13:00:02Z",
    model_name: "mock",
    model_version: "0.1.0",
    created_at: "2026-12-09T13:01:00Z",
    is_simulated: true,
    license_status: "simulated",
    validation_status: "confirmado",
    effective_class_code: "fisura_longitudinal",
    effective_class_label: "Fisura longitudinal",
    effective_severity: "baja",
    technical_note: "Fisura leve",
    validated_by: "user-1",
    validated_at: "2026-12-09T13:05:00Z",
    frame_storage_path: "org-1/srv-1/run-1/frame_1.jpg",
    frame_width: 640,
    frame_height: 480,
    timestamp_ms: 2000,
    survey_timestamp_ms: 2000,
    lat: -31.42,
    lon: -64.188,
  },
];

describe("SurveyResultsWorkspace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateSignedUrl.mockResolvedValue({
      data: { signedUrl: "http://127.0.0.1:54521/storage/v1/object/sign/frame.jpg" },
    });
    mockRpc.mockResolvedValue({ data: { id: "val-1" }, error: null });
  });

  it("orders by chainage, applies filters, renders disclaimers and calls validate_observation RPC", async () => {
    render(
      <SurveyResultsWorkspace
        surveyId="srv-1"
        routeLabel="RP-9 · Prueba"
        runs={[
          {
            id: "run-1",
            video_id: "vid-1",
            pipeline_version: "1.0",
            model_name: "mock",
            model_version: "0.1.0",
            is_simulated: true,
            license_status: "simulated",
            status: "revision_pendiente",
            started_at: null,
            completed_at: null,
            created_at: "2026-12-09T13:00:00Z",
          },
        ]}
        initialObservations={BASE_OBS}
        initialValidations={[
          {
            id: "v-1",
            observation_id: "obs-fisura",
            decision: "confirmado",
            validated_class_code: null,
            validated_severity: "baja",
            technical_note: "Fisura leve",
            validated_by: "user-1",
            validated_at: "2026-12-09T13:05:00Z",
          },
        ]}
        indicatorClasses={[
          { code: "bache", label_es: "Bache" },
          { code: "fisura_longitudinal", label_es: "Fisura longitudinal" },
        ]}
        trackGeoJson={null}
      />,
    );

    // Ordenado por progresiva ascendente: km 12,050 antes que km 12,200
    const buttons = screen.getAllByRole("button", { name: /km 12,/ });
    expect(buttons[0].textContent).toContain("km 12,050 (estimada)");
    expect(buttons[1].textContent).toContain("km 12,200 (estimada)");

    expect(
      screen.getAllByText("Resultado simulado – no es una detección real").length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId("results-map-container")).toBeInTheDocument();
    await waitFor(() => {
      expect(mockSetWorkerUrl).toHaveBeenCalledWith("/maplibre-gl-worker.mjs");
    });

    // Filtramos por clase Bache -> queda 1 observación y al validar llama validate_observation
    fireEvent.change(screen.getByLabelText("Filtrar por clase"), {
      target: { value: "bache" },
    });
    expect(screen.getAllByRole("button", { name: /km 12,/ })).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Guardar validación" }));
    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith(
        "validate_observation",
        expect.objectContaining({
          p_observation_id: "obs-bache",
          p_decision: "confirmado",
        }),
      );
    });
  });
});
