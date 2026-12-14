/**
 * Auditoría 2026-12-10 — Tanda 1.
 * A-03: solo el admin edita, emite y comparte informes.
 * M-02: solo se comparten informes emitidos; el error mostrado es genérico.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReportDetailClient } from "@/components/ReportDetailClient";
import { ReportsListClient } from "@/components/ReportsListClient";
import type { ReportEvidenceBundle } from "@/lib/report-pdf";

const mockRpc = vi.fn();
const mockInsert = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
    rpc: mockRpc,
    from: () => ({
      insert: (row: unknown) => {
        mockInsert(row);
        return {
          select: () => ({ single: async () => ({ data: { id: "r-new" }, error: null }) }),
          then: (res: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(res),
        };
      },
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  }),
}));

function bundle(status: "borrador" | "emitido"): ReportEvidenceBundle {
  return {
    report: {
      id: "rep-1",
      org_id: "org-1",
      route_id: "route-1",
      direction: "ascendente",
      marking_work_id: null,
      date_from: "2026-01-01",
      date_to: "2026-02-01",
      title: "Informe",
      client_name: "Comitente",
      scope_text: "Alcance",
      status,
      version_number: status === "emitido" ? 1 : null,
      contains_simulated: false,
      system_version: "2.0.0",
      emitted_at: status === "emitido" ? "2026-02-02T00:00:00Z" : null,
    },
    route: { id: "route-1", code: "RP-1", name: "Ruta" },
    marking_work: null,
    surveys: [],
    validated_observations: [],
    original_videos: [],
    evidence_frames: [],
    paint_segments: [],
    contains_simulated: false,
    contains_internal_review: false,
  } as unknown as ReportEvidenceBundle;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => cleanup());

describe("ReportDetailClient por rol", () => {
  it("A-03: un validador no ve emitir, editar ni compartir", () => {
    render(<ReportDetailClient bundle={bundle("borrador")} isClientReader={false} canManage={false} pdfSha256={null} />);
    expect(screen.queryByText(/Emitir versión final/)).toBeNull();
    expect(screen.queryByText(/Guardar borrador/)).toBeNull();
    expect(screen.queryByText(/Compartir acceso/)).toBeNull();
  });

  it("M-02: el admin no puede compartir un borrador", () => {
    render(<ReportDetailClient bundle={bundle("borrador")} isClientReader={false} canManage pdfSha256={null} />);
    expect(screen.getByText(/Emitir versión final/)).toBeInTheDocument();
    expect(screen.queryByText(/Compartir acceso/)).toBeNull();
  });

  it("M-02: el admin comparte un emitido y ve un error genérico si falla", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "No existe un usuario registrado con el email x@y.z" } });
    render(<ReportDetailClient bundle={bundle("emitido")} isClientReader={false} canManage pdfSha256={"a".repeat(64)} />);
    fireEvent.change(screen.getByPlaceholderText("comitente@vial.local"), { target: { value: "x@y.z" } });
    fireEvent.click(screen.getByText(/Compartir acceso/));
    await waitFor(() => expect(screen.getByText("No se pudo compartir el informe.")).toBeInTheDocument());
    expect(screen.queryByText(/No existe un usuario/)).toBeNull();
  });
});

describe("ReportsListClient", () => {
  it("A-03: solo el admin ve el formulario de nuevo borrador", () => {
    render(<ReportsListClient orgId="org-1" canManage={false} routes={[]} markingWorks={[]} reports={[]} isClientReader={false} />);
    expect(screen.queryByText(/Crear borrador/)).toBeNull();
  });
});

describe("validación y carga en lote por rol (A-03)", () => {
  const observation = {
    id: "obs-1",
    org_id: "org-1",
    survey_id: "s-1",
    video_id: "v-1",
    run_id: "run-1",
    frame_id: "f-1",
    detection_index: 0,
    indicator_group: "baches",
    class_code: "bache",
    class_label: "Bache",
    proposed_severity: null,
    confidence: 0.9,
    bbox: { x: 0, y: 0, w: 10, h: 10 },
    metrics: null,
    chainage_km: 12.3,
    chainage_is_estimated: true,
    position_confidence: "C",
    observed_at: null,
    model_name: "rfdetr",
    model_version: "0.1.0",
    created_at: "2026-12-01T00:00:00Z",
    is_simulated: false,
    license_status: "verified",
    validation_status: "detectado_por_ia",
    effective_class_code: "bache",
    effective_class_label: "Bache",
    effective_severity: null,
    technical_note: null,
    validated_by: null,
    validated_at: null,
    lat: -31.0,
    lon: -64.0,
    frame_storage_path: "org-1/s-1/f/0.jpg",
    frame_width: 640,
    frame_height: 480,
  } as unknown as import("@/lib/export").ObservationMapRow;

  it("un operador no ve el formulario de validación", async () => {
    const { ObservationEvidenceCard } = await import("@/components/ObservationEvidenceCard");
    render(
      <ObservationEvidenceCard
        observation={observation}
        validations={[]}
        indicatorClasses={[]}
        onValidate={vi.fn()}
        canValidate={false}
      />,
    );
    expect(screen.queryByText("Confirmar")).toBeNull();
  });

  it("un validador sí ve el formulario de validación", async () => {
    const { ObservationEvidenceCard } = await import("@/components/ObservationEvidenceCard");
    render(
      <ObservationEvidenceCard
        observation={observation}
        validations={[]}
        indicatorClasses={[]}
        onValidate={vi.fn()}
        canValidate
      />,
    );
    expect(screen.getByText("Confirmar")).toBeInTheDocument();
  });

  it("la carga en lote no ofrece crear rutas a quien no es admin", async () => {
    const { BatchUploadWorkspace } = await import("@/components/BatchUploadWorkspace");
    render(
      <BatchUploadWorkspace
        orgId="org-1"
        orgName="Org"
        routes={[{ id: "r-1", code: "RP-1", name: "Ruta" }]}
        canCreateRoutes={false}
      />,
    );
    expect(screen.queryByText("Nueva ruta")).toBeNull();
  });
});
