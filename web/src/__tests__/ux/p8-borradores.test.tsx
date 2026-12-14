// Rediseño UX §7.4: el ingeniero (validator) crea y edita borradores; emitir y compartir
// siguen siendo del admin. La base lo aplica (pgTAP 22); la interfaz lo refleja.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReportDetailClient } from "@/components/ReportDetailClient";
import { ReportsListClient } from "@/components/ReportsListClient";
import type { ReportEvidenceBundle } from "@/lib/report-pdf";
import { canEditReportDrafts, canEmitReports } from "@/lib/roles";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
    rpc: vi.fn(),
    from: () => ({ insert: vi.fn(), update: () => ({ eq: async () => ({ error: null }) }) }),
  }),
}));
afterEach(() => cleanup());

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


describe("permisos de borradores", () => {
  it("crean y editan borradores: admin e ingeniero; nadie más", () => {
    expect(["admin", "validator", "operator", "viewer", "client_reader", null].map(canEditReportDrafts)).toEqual([true, true, false, false, false, false]);
  });
  it("emitir y compartir: solo admin", () => {
    expect(["admin", "validator", "operator", "viewer", "client_reader", null].map(canEmitReports)).toEqual([true, false, false, false, false, false]);
  });
  it("el ingeniero ve el formulario de nuevo borrador", () => {
    render(<ReportsListClient orgId="org-1" canManage={false} canCreateDraft routes={[]} markingWorks={[]} reports={[]} isClientReader={false} />);
    expect(screen.getByText(/Crear borrador/)).toBeInTheDocument();
  });
  it("el ingeniero edita el borrador pero no lo emite ni lo comparte", () => {
    render(<ReportDetailClient bundle={bundle("borrador")} isClientReader={false} canManage={false} canEditDraft pdfSha256={null} />);
    expect(screen.getByText(/Guardar borrador/)).toBeInTheDocument();
    expect(screen.queryByText(/Emitir versión final/)).toBeNull();
    expect(screen.queryByText(/Compartir acceso/)).toBeNull();
  });
  it("un informe emitido no se edita, ni siquiera con permiso de borrador", () => {
    render(<ReportDetailClient bundle={bundle("emitido")} isClientReader={false} canManage={false} canEditDraft pdfSha256={"a".repeat(64)} />);
    expect(screen.queryByText(/Guardar borrador/)).toBeNull();
    expect(screen.queryByText(/Compartir acceso/)).toBeNull();
  });
});
