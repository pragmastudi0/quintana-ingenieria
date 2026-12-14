// Severidad visual (pedido del 2026-12-10; reemplaza M-11 y retira su test, que verificaba lo
// contrario): la severidad la asigna el ingeniero al validar; la confianza es «confianza de la
// detección» y nunca se presenta como severidad.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ObservationEvidenceCard } from "@/components/ObservationEvidenceCard";
import { QuickReview } from "@/components/review/QuickReview";
import { ReviewPanel } from "@/components/review/ReviewPanel";
import { SeverityGuide } from "@/components/review/SeverityGuide";
import * as domain from "@/lib/domain";
import { observationsToCsv, observationsToGeoJson, type ObservationMapRow } from "@/lib/export";
import { DEFAULT_TIERS } from "@/lib/review";
import { SEVERITY_GUIDE } from "@/lib/severity";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) },
  }),
}));

let ioCallbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
class FakeIO {
  constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
    ioCallbacks.push(cb);
  }
  observe() {}
  disconnect() {}
}
beforeEach(() => {
  ioCallbacks = [];
  vi.stubGlobal("IntersectionObserver", FakeIO);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const BASE: ObservationMapRow = {
  id: "obs-1",
  org_id: "org-1",
  survey_id: "srv-1",
  video_id: "vid-1",
  run_id: "run-1",
  frame_id: "frm-1",
  detection_index: 0,
  indicator_group: "baches",
  class_code: "bache",
  class_label: "Bache",
  proposed_severity: "alta",
  confidence: 0.91,
  bbox: { x1: 10, y1: 20, x2: 110, y2: 80 },
  metrics: null,
  chainage_km: 12.345,
  chainage_is_estimated: true,
  position_confidence: "B",
  observed_at: null,
  model_name: "rfdetr",
  model_version: "1",
  created_at: "2026-12-09T13:01:00Z",
  is_simulated: false,
  license_status: "internal_review",
  validation_status: "detectado_por_ia",
  effective_class_code: "bache",
  effective_class_label: "Bache",
  effective_severity: null,
  technical_note: null,
  validated_by: null,
  validated_at: null,
  frame_storage_path: "org/f.jpg",
  frame_width: 1920,
  frame_height: 1080,
  timestamp_ms: 5000,
  survey_timestamp_ms: 5000,
  lat: -31.4,
  lon: -64.1,
};

function csvRecords(csv: string) {
  const [head, ...rows] = csv.split("\n");
  const cols = head.split(",");
  return { cols, rows: rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [cols[i], v]))) };
}

describe("la severidad ya no se deriva de la confianza", () => {
  it("no queda el rótulo de severidad sugerida", () => {
    expect("SUGGESTED_SEVERITY_LABEL" in domain).toBe(false);
  });

  it("CSV: sin columnas de severidad sugerida; solo la asignada y la confianza de la detección", () => {
    const { cols, rows } = csvRecords(
      observationsToCsv([BASE, { ...BASE, id: "obs-2", validation_status: "confirmado", effective_severity: "media" }]),
    );
    expect(cols.some((c) => c.includes("sugerida"))).toBe(false);
    expect(cols).toContain("severidad_asignada");
    expect(cols).toContain("confianza_deteccion");
    expect(rows[0].severidad_asignada).toBe("");
    expect(rows[1].severidad_asignada).toBe("media");
  });

  it("GeoJSON: sin severidad sugerida", () => {
    const [f] = observationsToGeoJson([BASE]).features as Array<{ properties: Record<string, unknown> }>;
    expect(f.properties).not.toHaveProperty("suggested_severity");
    expect(f.properties).not.toHaveProperty("suggested_severity_note");
    expect(f.properties).toMatchObject({ assigned_severity: null, detection_confidence: 0.91 });
  });

  it("ficha: muestra «confianza de la detección», nunca una severidad del modelo", () => {
    render(<ObservationEvidenceCard observation={BASE} validations={[]} indicatorClasses={[]} onValidate={vi.fn()} />);
    expect(screen.queryByTestId("suggested-severity")).toBeNull();
    expect(screen.getByText(/Confianza de la detección/)).toBeInTheDocument();
    expect(screen.queryByText(/Severidad alta/i)).toBeNull();
  });
});

describe("severidad asignada por el ingeniero", () => {
  it("es opcional al confirmar: sin elegir se guarda vacía", async () => {
    const onValidate = vi.fn().mockResolvedValue(undefined);
    render(<ObservationEvidenceCard observation={BASE} validations={[]} indicatorClasses={[]} onValidate={onValidate} />);
    const group = screen.getByRole("radiogroup", { name: "Severidad visual (opcional)" });
    expect(within(group).getByRole("radio", { name: "Sin asignar" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Guardar validación" }));
    await waitFor(() => expect(onValidate).toHaveBeenCalledWith(expect.objectContaining({ decision: "confirmado", validatedSeverity: null })));
  });

  it("individual: se elige baja, media o alta", async () => {
    const onValidate = vi.fn().mockResolvedValue(undefined);
    render(<ObservationEvidenceCard observation={BASE} validations={[]} indicatorClasses={[]} onValidate={onValidate} />);
    fireEvent.click(screen.getByRole("radio", { name: "Media" }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar validación" }));
    await waitFor(() => expect(onValidate).toHaveBeenCalledWith(expect.objectContaining({ validatedSeverity: "media" })));
  });

  it("en la grilla se asigna severidad a la selección", async () => {
    const onGridConfirm = vi.fn().mockResolvedValue(undefined);
    render(
      <ReviewPanel
        observations={[BASE, { ...BASE, id: "obs-2", frame_storage_path: "org/g.jpg" }]}
        tiers={DEFAULT_TIERS}
        classes={[{ code: "bache", label_es: "Bache" }]}
        videoUrls={{}}
        canClose
        onGridConfirm={onGridConfirm}
        onQuickDecide={vi.fn()}
        onZoneDecide={vi.fn()}
        onCloseReview={vi.fn()}
        onOpenObservation={vi.fn()}
        signFrames={vi.fn().mockResolvedValue({})}
      />,
    );
    fireEvent.change(screen.getByLabelText("Severidad para las marcadas"), { target: { value: "alta" } });
    act(() => ioCallbacks.forEach((cb) => cb([{ isIntersecting: true }])));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar las 2 marcadas" }));
    await waitFor(() => expect(onGridConfirm).toHaveBeenCalledWith(["obs-1", "obs-2"], "alta"));
  });

  it("en la revisión rápida también se puede asignar", async () => {
    const onDecide = vi.fn().mockResolvedValue(undefined);
    render(<QuickReview items={[BASE]} frameUrls={{}} videoUrls={{}} classes={[{ code: "bache", label_es: "Bache" }]} onDecide={onDecide} />);
    fireEvent.click(screen.getByRole("radio", { name: "Baja" }));
    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() =>
      expect(onDecide).toHaveBeenCalledWith({ id: "obs-1", decision: "confirmado", classCode: null, severity: "baja" }),
    );
  });
});

describe("guía visual por clase", () => {
  it("la configuración cubre D00, D10, D20 y D40 con criterios para los 3 niveles", () => {
    expect(SEVERITY_GUIDE.map((c) => c.rdd)).toEqual(["D00", "D10", "D20", "D40"]);
    for (const c of SEVERITY_GUIDE) {
      for (const lvl of ["baja", "media", "alta"] as const) {
        expect(c.niveles[lvl].criterio.length).toBeGreaterThan(10);
        expect(Array.isArray(c.niveles[lvl].fotos)).toBe(true);
      }
    }
  });

  it("se despliega con los criterios de la clase y lugar para 2–3 fotos por nivel", () => {
    render(<SeverityGuide classCode="bache" />);
    fireEvent.click(screen.getByText(/Guía de severidad: Bache \(D40\)/));
    const d40 = SEVERITY_GUIDE.find((c) => c.rdd === "D40")!;
    expect(screen.getByText(d40.niveles.alta.criterio)).toBeInTheDocument();
    expect(screen.getAllByTestId("severity-photo-slot").length).toBeGreaterThanOrEqual(6);
  });

  it("para clases sin guía no muestra nada", () => {
    const { container } = render(<SeverityGuide classCode="parche" />);
    expect(container.textContent).toBe("");
  });
});
