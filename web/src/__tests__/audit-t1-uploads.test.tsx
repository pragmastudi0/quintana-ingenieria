/**
 * Auditoría 2026-12-10 — Tanda 1.
 * A-01: el cliente no escribe metadatos que salen del análisis (duración, resolución, sha):
 *       inserta la fila y solo marca el fin de la subida.
 * B-03: el GPX se sube a una ruta única por subida, sin upsert.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SurveyUploadWorkspace } from "@/components/SurveyUploadWorkspace";
import {
  buildGpxStoragePath,
  buildMilestoneSnapshotPath,
  buildSurveyVideoInsert,
  MILESTONE_SNAPSHOT_UPLOAD_OPTIONS,
  SURVEY_VIDEO_UPLOADED_UPDATE,
} from "@/lib/upload-rows";

const mockInsert = vi.fn();
const mockUpdate = vi.fn();
const mockUpload = vi.fn();
const mockCreateResumableVideoUpload = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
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
      insert: mockInsert,
      update: (payload: unknown) => {
        mockUpdate(payload);
        return { eq: async () => ({ error: null }) };
      },
    }),
    rpc: vi.fn(async () => ({ data: [], error: null })),
    storage: { from: () => ({ upload: mockUpload }) },
  }),
}));
vi.mock("@/lib/tus-upload", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tus-upload")>();
  return { ...actual, createResumableVideoUpload: (o: unknown) => mockCreateResumableVideoUpload(o) };
});

const FORBIDDEN_VIDEO_KEYS = [
  "sha256",
  "duration_seconds",
  "width",
  "height",
  "recorded_at",
  "time_offset_seconds",
  "fps",
  "codec",
];

describe("helpers de filas de subida", () => {
  it("B-03: la ruta del GPX es única por subida y queda bajo gpx/", () => {
    const a = buildGpxStoragePath("org-1", "survey-1", "Mi ruta (1).gpx");
    const b = buildGpxStoragePath("org-1", "survey-1", "Mi ruta (1).gpx");
    expect(a).toMatch(/^org-1\/survey-1\/gpx\/[0-9a-f-]{36}-Mi_ruta__1_\.gpx$/);
    expect(a).not.toBe(b);
  });

  it("A-01: la fila nueva de video no incluye columnas del análisis", () => {
    const row = buildSurveyVideoInsert({
      id: "v-1",
      orgId: "org-1",
      surveyId: "s-1",
      chapterIndex: 1,
      recordingGroupId: null,
      storagePath: "org-1/s-1/v-1/a.mp4",
      file: new File(["x"], "a.mp4", { type: "video/mp4" }),
      uploadedBy: "user-1",
    });
    for (const k of FORBIDDEN_VIDEO_KEYS) expect(row).not.toHaveProperty(k);
    expect(row.upload_status).toBe("uploading");
    expect(SURVEY_VIDEO_UPLOADED_UPDATE).toEqual({ upload_status: "uploaded" });
  });
});

describe("capturas de mojones (B-02)", () => {
  it("van a <org>/<survey>/milestones/ y sin upsert (no hay política UPDATE en Storage)", () => {
    expect(buildMilestoneSnapshotPath("org-1", "s-1", "A")).toMatch(
      /^org-1\/s-1\/milestones\/cal-\d+-[0-9a-f]{8}-A\.jpg$/,
    );
    expect(MILESTONE_SNAPSHOT_UPLOAD_OPTIONS).toEqual({ contentType: "image/jpeg", upsert: false });
  });
});

describe("SurveyUploadWorkspace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInsert.mockResolvedValue({ error: null });
    mockUpload.mockResolvedValue({ data: {}, error: null });
    mockCreateResumableVideoUpload.mockReturnValue({ start: vi.fn(), pause: vi.fn(), getUploadUrl: () => null });
  });
  afterEach(() => cleanup());

  it("B-03: sube el GPX con upsert:false a una ruta única", async () => {
    render(<SurveyUploadWorkspace orgId="org-1" surveyId="survey-1" initialVideos={[]} initialRuns={[]} />);
    const input = document.getElementById("gps-file-input") as HTMLInputElement;
    const gpx = new File(["<gpx></gpx>"], "ruta.gpx", { type: "application/gpx+xml" });
    fireEvent.change(input, { target: { files: [gpx] } });
    await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
    const [path, , opts] = mockUpload.mock.calls[0];
    expect(path).toMatch(/^org-1\/survey-1\/gpx\/[0-9a-f-]{36}-ruta\.gpx$/);
    expect(opts).toEqual(expect.objectContaining({ upsert: false }));
  });

  it("A-01: el registro del video y el fin de subida no escriben metadatos del análisis", async () => {
    render(<SurveyUploadWorkspace orgId="org-1" surveyId="survey-1" initialVideos={[]} initialRuns={[]} />);
    const input = screen.getByLabelText(/Seleccionar video/i) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["v"], "IMG_1.MOV", { type: "video/quicktime" })] } });
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    for (const k of FORBIDDEN_VIDEO_KEYS) expect(mockInsert.mock.calls[0][0]).not.toHaveProperty(k);

    await waitFor(() => expect(mockCreateResumableVideoUpload).toHaveBeenCalledTimes(1));
    const opts = mockCreateResumableVideoUpload.mock.calls[0][0] as { onSuccess: () => Promise<void> };
    await opts.onSuccess();
    expect(mockUpdate).toHaveBeenCalledWith({ upload_status: "uploaded" });
  });
});
