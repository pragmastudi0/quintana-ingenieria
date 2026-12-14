// @vitest-environment node
/**
 * Auditoría 2026-12-10 — Tanda 1.
 * C-01 / A-03: solo un admin emite, y el PDF lo escribe el servidor (service_role) en una
 *              ruta propia por versión; emit_report se llama con el actor verificado.
 * M-03:        un informe emitido se sirve solo desde el PDF guardado, nunca regenerado.
 */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: { message: string } | null };

function chain(result: Result) {
  const c: Record<string, unknown> = {};
  for (const m of ["select", "eq", "order", "limit", "neq", "in"]) {
    c[m] = vi.fn(() => c);
  }
  c.maybeSingle = vi.fn(async () => result);
  c.single = vi.fn(async () => result);
  c.then = (resolve: (r: Result) => unknown) => Promise.resolve(result).then(resolve);
  return c;
}

const state = {
  user: { id: "user-1" } as { id: string } | null,
  role: "admin" as string | null,
  report: null as Record<string, unknown> | null,
  bundle: null as Record<string, unknown> | null,
  lastEmittedVersion: 2 as number | null,
  downloadBytes: null as Uint8Array | null,
  emitError: null as { message: string } | null,
};

const userClient = {
  auth: { getUser: vi.fn(async () => ({ data: { user: state.user } })) },
  rpc: vi.fn(async (fn: string) => {
    if (fn === "get_report_evidence_bundle") return { data: state.bundle, error: null };
    return { data: null, error: { message: `rpc inesperada ${fn}` } };
  }),
  from: vi.fn((table: string) => {
    if (table === "organization_members") {
      return chain({ data: state.role ? { role: state.role } : null, error: null });
    }
    if (table === "reports") return chain({ data: state.report, error: null });
    return chain({ data: null, error: null });
  }),
  storage: {
    from: vi.fn(() => ({
      download: vi.fn(async () =>
        state.downloadBytes
          ? { data: new Blob([Buffer.from(state.downloadBytes)]), error: null }
          : { data: null, error: { message: "no existe" } },
      ),
    })),
  },
};

const adminUpload = vi.fn<(...args: unknown[]) => Promise<{ data: object; error: null }>>(
  async () => ({ data: {}, error: null }),
);
const adminRemove = vi.fn(async () => ({ data: {}, error: null }));
const adminRpc = vi.fn(async () =>
  state.emitError
    ? { data: null, error: state.emitError }
    : { data: { id: "rep-1", status: "emitido" }, error: null },
);
const adminClient = {
  rpc: adminRpc,
  from: vi.fn(() =>
    chain({
      data: state.lastEmittedVersion === null ? null : { version_number: state.lastEmittedVersion },
      error: null,
    }),
  ),
  storage: { from: vi.fn(() => ({ upload: adminUpload, remove: adminRemove })) },
};

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => userClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => adminClient }));
const buildPdf = vi.fn(async () => ({ pdfBytes: new Uint8Array([1, 2, 3]), sha256: "f".repeat(64) }));
vi.mock("@/lib/report-pdf", () => ({ buildDefensibleReportPdf: buildPdf }));

const { GET, POST } = await import("./route");
const ctx = { params: Promise.resolve({ id: "rep-1" }) };
const req = {} as never;

function draftBundle() {
  return {
    report: {
      id: "rep-1",
      org_id: "org-1",
      route_id: "route-1",
      direction: "ascendente",
      status: "borrador",
      contains_simulated: false,
    },
    surveys: [],
    validated_observations: [],
    original_videos: [],
    evidence_frames: [],
    paint_segments: [],
    contains_simulated: false,
    contains_internal_review: false,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.user = { id: "user-1" };
  state.role = "admin";
  state.bundle = draftBundle();
  state.lastEmittedVersion = 2;
  state.emitError = null;
  state.downloadBytes = null;
  state.report = null;
});

describe("POST /api/reports/[id]/pdf (emitir)", () => {
  it("A-03: un validador no puede emitir (403) y no se escribe nada", async () => {
    state.role = "validator";
    const res = await POST(req, ctx);
    expect(res.status).toBe(403);
    expect(adminUpload).not.toHaveBeenCalled();
    expect(adminRpc).not.toHaveBeenCalled();
  });

  it("C-01: el admin emite; el servidor sube el PDF a <org>/<id>/v<n>.pdf sin upsert y emite con el actor", async () => {
    const res = await POST(req, ctx);
    expect(res.status).toBe(200);
    expect(adminUpload).toHaveBeenCalledWith(
      "org-1/rep-1/v3.pdf",
      expect.any(Uint8Array),
      expect.objectContaining({ upsert: false, contentType: "application/pdf" }),
    );
    expect(adminRpc).toHaveBeenCalledWith(
      "emit_report",
      expect.objectContaining({
        p_report_id: "rep-1",
        p_actor: "user-1",
        p_pdf_storage_path: "org-1/rep-1/v3.pdf",
        p_pdf_sha256: "f".repeat(64),
      }),
    );
    expect(userClient.storage.from).not.toHaveBeenCalledWith("survey-reports");
  });

  it("C-01: la primera versión de la ruta usa v1", async () => {
    state.lastEmittedVersion = null;
    await POST(req, ctx);
    expect(adminUpload.mock.calls[0][0]).toBe("org-1/rep-1/v1.pdf");
  });

  it("C-01: si emit_report falla, se borra el PDF huérfano", async () => {
    state.emitError = { message: "internal_review" };
    const res = await POST(req, ctx);
    expect(res.status).toBe(400);
    expect(adminRemove).toHaveBeenCalledWith(["org-1/rep-1/v3.pdf"]);
  });
});

describe("GET /api/reports/[id]/pdf (emitido)", () => {
  const stored = new Uint8Array([9, 9, 9]);
  const storedSha = createHash("sha256").update(stored).digest("hex");

  it("M-03: si el PDF guardado no se puede descargar, responde error y no regenera", async () => {
    state.report = { id: "rep-1", status: "emitido", version_number: 1, pdf_storage_path: "org-1/rep-1/v1.pdf", pdf_sha256: storedSha };
    const res = await GET(req, ctx);
    expect(res.status).toBe(502);
    expect(buildPdf).not.toHaveBeenCalled();
  });

  it("M-03: si el PDF guardado no coincide con el hash registrado, responde 409", async () => {
    state.report = { id: "rep-1", status: "emitido", version_number: 1, pdf_storage_path: "org-1/rep-1/v1.pdf", pdf_sha256: "0".repeat(64) };
    state.downloadBytes = stored;
    const res = await GET(req, ctx);
    expect(res.status).toBe(409);
    expect(buildPdf).not.toHaveBeenCalled();
  });

  it("M-03: sirve exactamente el PDF guardado cuando coincide el hash", async () => {
    state.report = { id: "rep-1", status: "emitido", version_number: 1, pdf_storage_path: "org-1/rep-1/v1.pdf", pdf_sha256: storedSha };
    state.downloadBytes = stored;
    const res = await GET(req, ctx);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(stored);
    expect(res.headers.get("X-Report-SHA256")).toBe(storedSha);
  });
});
