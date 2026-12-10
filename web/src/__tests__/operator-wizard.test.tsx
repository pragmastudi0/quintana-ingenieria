/**
 * Pantalla de relevamiento para el operador (2026-12-10): asistente de 4 pasos, progreso único,
 * avisos accionables, «Detalles técnicos» plegable y video rotulado a pedido.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewSurveyForm } from "@/components/NewSurveyForm";
import { SurveyUploadWorkspace } from "@/components/SurveyUploadWorkspace";
import type { ExistingRunRow, ProcessingJobRow } from "@/components/ProcessingRunsPanel";
import { INTERNAL_TERMS_PATTERN } from "@/lib/operator-ui";

const push = vi.fn();
const mockInsert = vi.fn();
const mockUpdateEq = vi.fn();
const mockRpc = vi.fn();
const mockUpload = vi.fn();
const mockTusStart = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/supabase/env", () => ({
  getSupabaseEnv: () => ({ url: "http://127.0.0.1:54521", anonKey: "anon-key" }),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "user-1" } } }),
      getSession: async () => ({ data: { session: { access_token: "t" } } }),
    },
    from: () => ({
      insert: (row: unknown) => {
        const res = mockInsert(row);
        return {
          then: (ok: (v: unknown) => unknown) => Promise.resolve(res).then(ok),
          select: () => ({ single: async () => ({ data: { id: "survey-new" }, error: null }) }),
        };
      },
      update: (patch: unknown) => ({ eq: (...a: unknown[]) => mockUpdateEq(patch, ...a) }),
      select: () => ({ eq: () => ({ order: async () => ({ data: null }) }) }),
    }),
    rpc: mockRpc,
    storage: {
      from: () => ({
        upload: mockUpload,
        createSignedUrl: async () => ({ data: { signedUrl: "https://example.invalid/x" } }),
      }),
    },
  }),
}));
vi.mock("@/lib/tus-upload", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tus-upload")>();
  return {
    ...actual,
    createResumableVideoUpload: () => ({ start: mockTusStart, pause: vi.fn(), getUploadUrl: () => null }),
  };
});

const ROUTES = [
  { id: "route-1", code: "RP 34", name: "Camino de las Altas Cumbres" },
  { id: "route-2", code: "RN 9", name: "Córdoba – Jesús María" },
];

const UPLOADED_VIDEO = {
  id: "vid-1",
  chapter_index: 1,
  recording_group_id: null,
  original_filename: "IMG_0001.MOV",
  file_size_bytes: 1024,
  sha256: "a".repeat(64),
  duration_seconds: 256,
  width: 1920,
  height: 1080,
  storage_path: "org-1/survey-1/vid-1/IMG_0001.MOV",
  upload_status: "uploaded",
  recorded_at: "2026-12-10T12:00:00Z",
  codec: "hevc",
};

const GPX_PATH = "org-1/survey-1/gpx/9f552b7c-f532-4349-af91-6342f91f6fb5-E9601-1.gpx";

function baseRun(partial: Partial<ExistingRunRow> = {}): ExistingRunRow {
  return {
    id: "run-1",
    video_id: "vid-1",
    pipeline_version: "1.0",
    model_name: "rfdetr-small-rdd2022",
    model_version: "0.1.0-rdd2022",
    is_simulated: false,
    license_status: "internal_review",
    status: "revision_pendiente",
    detections_count: 186,
    quality_summary: { confidence_threshold: 0.25, gps_source: "gpx", gps_coverage_pct: 99 },
    started_at: "2026-12-10T12:00:00Z",
    completed_at: "2026-12-10T12:20:00Z",
    created_at: "2026-12-10T12:00:00Z",
    ...partial,
  };
}

function job(partial: Partial<ProcessingJobRow>): ProcessingJobRow {
  return {
    id: Math.random().toString(36).slice(2),
    run_id: "run-1",
    video_id: "vid-1",
    job_type: "extract_frames",
    segment_index: 0,
    segment_start_seconds: 0,
    segment_end_seconds: 60,
    status: "completed",
    attempts: 1,
    max_attempts: 3,
    progress_pct: 100,
    error_message: null,
    locked_by: null,
    ...partial,
  };
}

const SURVEY_INFO = {
  routeId: "route-1",
  routeLabel: "RP 34 · Camino de las Altas Cumbres",
  direction: "ascendente" as const,
  surveyDate: "2026-12-10",
};

function renderWorkspace(props: Partial<Parameters<typeof SurveyUploadWorkspace>[0]> = {}) {
  return render(
    <SurveyUploadWorkspace
      orgId="org-1"
      surveyId="survey-1"
      initialVideos={[]}
      initialRuns={[]}
      routes={ROUTES}
      surveyInfo={SURVEY_INFO}
      {...props}
    />,
  );
}

function step() {
  return screen.getByTestId("wizard-step");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockInsert.mockReturnValue({ error: null });
  mockUpdateEq.mockResolvedValue({ error: null });
  mockRpc.mockResolvedValue({ data: [], error: null });
  mockUpload.mockResolvedValue({ data: {}, error: null });
  mockTusStart.mockResolvedValue(undefined);
});
afterEach(() => cleanup());

describe("Paso 1 · Recorrido", () => {
  it("pide solo ruta, sentido y fecha", () => {
    render(<NewSurveyForm orgId="org-1" orgName="Org" routes={ROUTES} />);
    const s = step();
    expect(within(s).getByText(/Recorrido/)).toBeInTheDocument();
    expect(within(s).getByLabelText("Ruta")).toBeInTheDocument();
    expect(within(s).getByRole("button", { name: /ascendente/i })).toBeInTheDocument();
    expect(within(s).getByLabelText("Fecha del recorrido")).toBeInTheDocument();
    expect(within(s).queryByText(/Progresiva/i)).toBeNull();
    expect(within(s).queryByText(/Cámara/i)).toBeNull();
    expect(within(s).queryByText(/Fuente de GPS/i)).toBeNull();
    expect(within(s).queryByText(/Desfase/i)).toBeNull();
    expect(within(s).getByRole("button", { name: "Siguiente" })).toBeInTheDocument();
  });

  it("«Siguiente» crea el relevamiento y pasa a Archivos", async () => {
    render(<NewSurveyForm orgId="org-1" orgName="Org" routes={ROUTES} />);
    fireEvent.change(screen.getByLabelText("Ruta"), { target: { value: "route-2" } });
    fireEvent.click(screen.getByRole("button", { name: /descendente/i }));
    fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/relevamientos/survey-new?paso=2"));
    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({ route_id: "route-2", direction: "descendente", org_id: "org-1" }),
    );
  });

  it("desde un relevamiento ya creado, «Atrás» en Archivos vuelve a Recorrido y guarda cambios", async () => {
    renderWorkspace({ initialStep: 2 });
    fireEvent.click(within(step()).getByRole("button", { name: "Atrás" }));
    expect(within(step()).getByLabelText("Ruta")).toHaveValue("route-1");
    fireEvent.change(within(step()).getByLabelText("Ruta"), { target: { value: "route-2" } });
    fireEvent.click(within(step()).getByRole("button", { name: "Siguiente" }));
    await waitFor(() =>
      expect(mockUpdateEq).toHaveBeenCalledWith(
        expect.objectContaining({ route_id: "route-2", direction: "ascendente", survey_date: "2026-12-10" }),
        "id",
        "survey-1",
      ),
    );
    await waitFor(() => expect(within(step()).getByText(/Arrastrá/)).toBeInTheDocument());
  });
});

describe("Paso 2 · Archivos", () => {
  it("una sola zona recibe video y GPX juntos y los empareja", async () => {
    renderWorkspace({ initialStep: 2 });
    const input = within(step()).getByLabelText(/Seleccionar videos y GPX/i) as HTMLInputElement;
    const video = new File(["v"], "IMG_0001.MOV", { type: "video/quicktime" });
    const gpx = new File(["<gpx></gpx>"], "recorrido.gpx", { type: "application/gpx+xml" });
    fireEvent.change(input, { target: { files: [video, gpx] } });
    await waitFor(() => expect(mockTusStart).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
    expect(mockInsert).toHaveBeenCalledTimes(1);
    expect(within(step()).getByText("IMG_0001.MOV")).toBeInTheDocument();
    expect(within(step()).getByText("recorrido.gpx")).toBeInTheDocument();
  });

  it("muestra nombre original, duración y tilde verde; nada técnico", () => {
    renderWorkspace({
      initialStep: 2,
      initialVideos: [UPLOADED_VIDEO],
      initialExternalGpsPath: GPX_PATH,
    });
    const s = step();
    expect(within(s).getByText("IMG_0001.MOV")).toBeInTheDocument();
    expect(within(s).getByText("4:16")).toBeInTheDocument();
    expect(within(s).getByText("E9601-1.gpx")).toBeInTheDocument();
    expect(within(s).queryByText(/9f552b7c/)).toBeNull();
    expect(within(s).getAllByLabelText("Listo").length).toBe(2);
    expect(s.textContent).not.toMatch(/TUS|fragmento|Supabase|Vercel|MiB|SHA/i);
  });

  it("«Siguiente» se habilita cuando hay un video subido", () => {
    renderWorkspace({ initialStep: 2 });
    expect(within(step()).getByRole("button", { name: "Siguiente" })).toBeDisabled();
    cleanup();
    renderWorkspace({ initialStep: 2, initialVideos: [UPLOADED_VIDEO], initialExternalGpsPath: GPX_PATH });
    fireEvent.click(within(step()).getByRole("button", { name: "Siguiente" }));
    expect(within(step()).getByText("¿Viste un cartel de km en el video?")).toBeInTheDocument();
  });

  it("si el video parece editado, sugiere subir el original", () => {
    renderWorkspace({
      initialStep: 2,
      initialVideos: [{ ...UPLOADED_VIDEO, original_filename: "E96-1_km.mp4", recorded_at: null, codec: "mpeg4" }],
    });
    expect(within(step()).getByText(/subí el original del teléfono, sin procesar/)).toBeInTheDocument();
  });
});

describe("Paso 3 · Mojones (opcional)", () => {
  it("pregunta por el cartel y muestra solo km, instante y miniatura", () => {
    renderWorkspace({
      initialStep: 3,
      initialVideos: [UPLOADED_VIDEO],
      initialExternalGpsPath: GPX_PATH,
      initialPrimaryVideoUrl: "https://example.invalid/v.mov",
      initialPrimaryVideoId: "vid-1",
      initialGpxText: "<gpx></gpx>",
    });
    const s = step();
    expect(within(s).getByText("¿Viste un cartel de km en el video?")).toBeInTheDocument();
    expect(s.querySelector("video")).not.toBeNull();
    expect(within(s).getByLabelText("Km del cartel")).toBeInTheDocument();
    expect(within(s).getByRole("button", { name: "Usar este instante" })).toBeInTheDocument();
    expect(within(s).getByRole("button", { name: "+ Agregar otro mojón" })).toBeInTheDocument();
    expect(s.textContent).not.toMatch(/factor|d\(A\)|confianza|versi[oó]n|coordenada|latitud/i);
  });

  it("«+ Agregar otro mojón» agrega un segundo cartel", () => {
    renderWorkspace({
      initialStep: 3,
      initialVideos: [UPLOADED_VIDEO],
      initialPrimaryVideoUrl: "https://example.invalid/v.mov",
      initialPrimaryVideoId: "vid-1",
      initialGpxText: "<gpx></gpx>",
    });
    fireEvent.click(within(step()).getByRole("button", { name: "+ Agregar otro mojón" }));
    expect(within(step()).getAllByLabelText("Km del cartel")).toHaveLength(2);
  });

  it("es opcional: «Siguiente» sin mojones pasa a Procesar; «Atrás» vuelve a Archivos", () => {
    renderWorkspace({ initialStep: 3, initialVideos: [UPLOADED_VIDEO] });
    fireEvent.click(within(step()).getByRole("button", { name: "Siguiente" }));
    expect(within(step()).getByRole("button", { name: "Procesar" })).toBeInTheDocument();
    fireEvent.click(within(step()).getByRole("button", { name: "Atrás" }));
    fireEvent.click(within(step()).getByRole("button", { name: "Atrás" }));
    expect(within(step()).getByText(/Arrastrá/)).toBeInTheDocument();
  });
});

describe("Paso 4 · Procesar", () => {
  it("resume en 3 líneas y procesa con el modelo real", async () => {
    renderWorkspace({ initialStep: 4, initialVideos: [UPLOADED_VIDEO], initialExternalGpsPath: GPX_PATH });
    const lines = within(step()).getAllByRole("listitem");
    expect(lines).toHaveLength(3);
    expect(lines[0].textContent).toMatch(/RP 34/);
    expect(lines[1].textContent).toMatch(/IMG_0001\.MOV/);
    expect(lines[1].textContent).toMatch(/E9601-1\.gpx/);
    expect(lines[2].textContent).toMatch(/mojones/i);
    fireEvent.click(within(step()).getByRole("button", { name: "Procesar" }));
    await waitFor(() =>
      expect(mockRpc).toHaveBeenCalledWith("start_survey_processing", {
        p_survey_id: "survey-1",
        p_model_name: "rfdetr-small-rdd2022",
        p_model_version: "0.1.0-rdd2022",
        p_pipeline_version: "1.0",
      }),
    );
  });
});

describe("Durante el procesamiento", () => {
  it("una barra única con porcentaje, tiempo restante y estado en palabras simples", () => {
    renderWorkspace({
      initialVideos: [UPLOADED_VIDEO],
      initialRuns: [baseRun({ status: "procesando", detections_count: 0, completed_at: null })],
      initialJobs: [
        job({ job_type: "validate_video" }),
        job({ job_type: "extract_frames", segment_index: 0 }),
        job({ job_type: "extract_frames", segment_index: 1 }),
        job({ job_type: "detect_defects", segment_index: 0 }),
        job({ job_type: "detect_defects", segment_index: 1, status: "running", progress_pct: 50 }),
      ],
    });
    const panel = screen.getByTestId("operator-progress");
    const bar = within(panel).getByRole("progressbar");
    expect(Number(bar.getAttribute("aria-valuenow"))).toBeGreaterThan(50);
    expect(within(panel).getByText(/\d+ %/)).toBeInTheDocument();
    expect(within(panel).getByText(/restante/)).toBeInTheDocument();
    for (const word of ["Subido", "Preparando", "Analizando", "Listo"]) {
      expect(within(panel).getByText(word)).toBeInTheDocument();
    }
    expect(within(panel).getByText("Analizando")).toHaveAttribute("aria-current", "step");
    expect(panel.textContent).not.toMatch(/Tramo|Trabajo|historial/i);
  });
});

describe("Al terminar", () => {
  it("«Listo: N deterioros para revisar» con «Ver resultados»", () => {
    renderWorkspace({ initialVideos: [UPLOADED_VIDEO], initialRuns: [baseRun()] });
    const panel = screen.getByTestId("operator-progress");
    expect(within(panel).getByText("Listo: 186 deterioros para revisar")).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "Ver resultados" })).toHaveAttribute(
      "href",
      "/relevamientos/survey-1/resultados",
    );
  });

  it("con 0 detecciones lo dice claro", () => {
    renderWorkspace({ initialVideos: [UPLOADED_VIDEO], initialRuns: [baseRun({ detections_count: 0 })] });
    expect(
      screen.getByText("Listo: no se detectaron deterioros en este recorrido."),
    ).toBeInTheDocument();
  });

  it("video sin hora de grabación: aviso accionable", () => {
    renderWorkspace({
      initialVideos: [{ ...UPLOADED_VIDEO, recorded_at: null }],
      initialRuns: [baseRun()],
    });
    expect(
      screen.getByText(
        "Este video no tiene la hora de grabación. Revisá en el mapa que los puntos coincidan; si están corridos, ajustá el desfase.",
      ),
    ).toBeInTheDocument();
  });
});

describe("Video rotulado a pedido", () => {
  it("se pide con un botón y no se genera solo", async () => {
    renderWorkspace({ initialVideos: [UPLOADED_VIDEO], initialRuns: [baseRun()] });
    fireEvent.click(screen.getByRole("button", { name: "Generar video rotulado" }));
    await waitFor(() =>
      expect(mockRpc).toHaveBeenCalledWith("request_labeled_video", { p_run_id: "run-1" }),
    );
    expect(await screen.findByText(/Te avisamos acá cuando esté listo/)).toBeInTheDocument();
  });

  it("cuando está listo se ofrece la descarga", () => {
    renderWorkspace({
      initialVideos: [UPLOADED_VIDEO],
      initialRuns: [baseRun()],
      initialDerivatives: [
        {
          id: "d1",
          run_id: "run-1",
          source_video_id: "vid-1",
          source_sha256: "a".repeat(64),
          derivative_type: "labeled_1080p_h264",
          storage_path: "x.mp4",
          sha256: "b".repeat(64),
          file_size_bytes: 10,
          width: 1920,
          height: 1080,
          duration_seconds: 256,
          crf: 22,
          encoding_ms: 1000,
          signed_url: "https://example.invalid/rotulado.mp4",
          created_at: "2026-12-10T12:30:00Z",
        },
      ],
    });
    const panel = screen.getByTestId("operator-progress");
    expect(within(panel).getByRole("link", { name: "Descargar video rotulado" })).toHaveAttribute(
      "href",
      "https://example.invalid/rotulado.mp4",
    );
    expect(within(panel).queryByRole("button", { name: "Generar video rotulado" })).toBeNull();
  });
});

describe("Detalles técnicos", () => {
  const runs = [baseRun()];

  it("plegable y cerrada por defecto para el operador", () => {
    renderWorkspace({ initialVideos: [UPLOADED_VIDEO], initialRuns: runs, isAdmin: false });
    const details = screen.getByText("Detalles técnicos").closest("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
  });

  it("abierta por defecto para admin, con lo técnico adentro", () => {
    renderWorkspace({
      initialVideos: [UPLOADED_VIDEO],
      initialRuns: runs,
      initialExternalGpsPath: GPX_PATH,
      isAdmin: true,
    });
    const details = screen.getByText("Detalles técnicos").closest("details") as HTMLDetailsElement;
    expect(details.open).toBe(true);
    const text = details.textContent ?? "";
    expect(text).toMatch(/SHA-256/);
    expect(text).toMatch(/rfdetr-small-rdd2022/);
    expect(text).toMatch(/0\.25/);
    expect(text).toMatch(/Cobertura GPS/);
    expect(text).toMatch(/Desfase/);
    expect(text).toMatch(/desenfoque/i);
    expect(text).toMatch(/coordenada/i);
    expect(text).toMatch(/E9601-1\.gpx/);
    expect(text).not.toMatch(/9f552b7c/);
  });

  it("el umbral nunca se muestra como «—»", () => {
    renderWorkspace({
      initialVideos: [UPLOADED_VIDEO],
      initialRuns: [baseRun({ status: "procesando", quality_summary: {}, detections_count: 0 })],
      isAdmin: true,
    });
    const details = screen.getByText("Detalles técnicos").closest("details") as HTMLDetailsElement;
    expect(details.textContent).not.toMatch(/Umbral:\s*—/);
  });
});

describe("Textos", () => {
  it("la pantalla no menciona términos internos en ningún estado", () => {
    const states: Array<Partial<Parameters<typeof SurveyUploadWorkspace>[0]>> = [
      { initialStep: 2 },
      { initialStep: 2, initialVideos: [{ ...UPLOADED_VIDEO, upload_status: "uploading" }] },
      { initialStep: 3, initialVideos: [UPLOADED_VIDEO], initialGpxText: "<gpx></gpx>" },
      { initialStep: 4, initialVideos: [UPLOADED_VIDEO] },
      {
        initialVideos: [UPLOADED_VIDEO],
        initialRuns: [baseRun({ status: "procesando", detections_count: 0 })],
        initialJobs: [job({ job_type: "validate_video", status: "running" })],
        isAdmin: true,
      },
      { initialVideos: [UPLOADED_VIDEO], initialRuns: [baseRun()], isAdmin: true },
    ];
    for (const props of states) {
      renderWorkspace(props);
      expect(document.body.textContent).not.toMatch(INTERNAL_TERMS_PATTERN);
      cleanup();
    }
    render(<NewSurveyForm orgId="org-1" orgName="Org" routes={ROUTES} />);
    expect(document.body.textContent).not.toMatch(INTERNAL_TERMS_PATTERN);
  });
});
