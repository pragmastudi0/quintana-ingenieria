import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GridReview } from "@/components/review/GridReview";
import { QuickReview } from "@/components/review/QuickReview";
import { ZoneReview } from "@/components/review/ZoneReview";
import { ReviewPanel } from "@/components/review/ReviewPanel";
import { DEFAULT_TIERS, proposeZones } from "@/lib/review";
import type { ObservationMapRow } from "@/lib/export";

// IntersectionObserver controlable: el test decide cuándo se «ve» el final de la grilla.
let ioCallbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
class FakeIO {
  constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
    ioCallbacks.push(cb);
  }
  observe() {}
  disconnect() {}
  unobserve() {}
}
function reachEndOfGrid() {
  act(() => ioCallbacks.forEach((cb) => cb([{ isIntersecting: true }])));
}

// jsdom no implementa PointerEvent: uno mínimo sobre MouseEvent (que sí trae clientX).
class FakePointerEvent extends MouseEvent {
  pointerType: string;
  constructor(type: string, init: MouseEventInit & { pointerType?: string } = {}) {
    super(type, init);
    this.pointerType = init.pointerType ?? "mouse";
  }
}

beforeEach(() => {
  ioCallbacks = [];
  vi.stubGlobal("IntersectionObserver", FakeIO);
  vi.stubGlobal("PointerEvent", FakePointerEvent);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function row(id: string, over: Partial<ObservationMapRow> = {}): ObservationMapRow {
  return {
    id,
    org_id: "org-1",
    survey_id: "srv-1",
    video_id: "vid-1",
    run_id: "run-1",
    frame_id: `frame-${id}`,
    detection_index: 0,
    indicator_group: "baches",
    class_code: "bache",
    class_label: "Bache",
    proposed_severity: null,
    confidence: 0.9,
    bbox: { x1: 10, y1: 20, x2: 110, y2: 80 },
    metrics: null,
    chainage_km: 4.1,
    chainage_is_estimated: true,
    position_confidence: "B",
    observed_at: null,
    model_name: "rfdetr",
    model_version: "1",
    created_at: "2026-12-10T00:00:00Z",
    is_simulated: false,
    license_status: "internal_review",
    validation_status: "detectado_por_ia",
    effective_class_code: "bache",
    effective_class_label: "Bache",
    effective_severity: null,
    technical_note: null,
    validated_by: null,
    validated_at: null,
    frame_storage_path: `org/frames/${id}.jpg`,
    frame_width: 1920,
    frame_height: 1080,
    timestamp_ms: 12_000,
    survey_timestamp_ms: 12_000,
    lat: -31,
    lon: -64,
    ...over,
  };
}

const CLASSES = [
  { code: "fisura_longitudinal", label_es: "Fisura longitudinal" },
  { code: "fisura_transversal", label_es: "Fisura transversal" },
  { code: "piel_de_cocodrilo", label_es: "Piel de cocodrilo" },
  { code: "bache", label_es: "Bache" },
];

describe("GridReview (bandeja Alta)", () => {
  it("premarca todas, se desmarcan con un clic y confirma solo las marcadas tras recorrer hasta el final", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onOpen = vi.fn();
    const items = [row("a"), row("b"), row("c")];
    render(<GridReview items={items} frameUrls={{}} onConfirm={onConfirm} onOpen={onOpen} />);

    const tiles = screen.getAllByRole("button", { pressed: true });
    expect(tiles).toHaveLength(3);

    const confirm = screen.getByRole("button", { name: "Confirmar las 3 marcadas" });
    expect(confirm).toBeDisabled();
    expect(screen.getByText(/Recorré la grilla hasta el final/)).toBeInTheDocument();

    fireEvent.click(tiles[1]);
    expect(tiles[1]).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Confirmar las 2 marcadas" })).toBeDisabled();

    reachEndOfGrid();
    const enabled = screen.getByRole("button", { name: "Confirmar las 2 marcadas" });
    expect(enabled).toBeEnabled();
    fireEvent.click(enabled);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(["a", "c"]));
  });

  it("doble clic abre el detalle sin cambiar la marca", () => {
    const onOpen = vi.fn();
    render(<GridReview items={[row("a")]} frameUrls={{}} onConfirm={vi.fn()} onOpen={onOpen} />);
    const tile = screen.getByRole("button", { pressed: true });
    fireEvent.click(tile);
    fireEvent.click(tile);
    fireEvent.doubleClick(tile);
    expect(onOpen).toHaveBeenCalledWith("a");
    expect(tile).toHaveAttribute("aria-pressed", "true");
  });

  it("dibuja la caja de la detección sobre la miniatura", () => {
    render(
      <GridReview
        items={[row("a")]}
        frameUrls={{ "org/frames/a.jpg": "http://x/a.jpg" }}
        onConfirm={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    const box = screen.getByTestId("detection-box");
    expect(box).toHaveAttribute("x", "10");
    expect(box).toHaveAttribute("width", "100");
  });
});

describe("QuickReview (bandejas Media y Baja)", () => {
  const items = [
    row("m1", { confidence: 0.45, chainage_km: 4.2 }),
    row("m2", { confidence: 0.4, chainage_km: 4.3, effective_class_code: "fisura_longitudinal", class_code: "fisura_longitudinal", effective_class_label: "Fisura longitudinal" }),
    row("m3", { confidence: 0.42, chainage_km: 4.4 }),
  ];

  it("muestra clase, confianza, km, mini-video de 2 s y avanza solo con C y D", async () => {
    const onDecide = vi.fn().mockResolvedValue(undefined);
    render(
      <QuickReview
        items={items}
        frameUrls={{}}
        videoUrls={{ "vid-1": "http://x/v.mp4" }}
        classes={CLASSES}
        onDecide={onDecide}
      />,
    );
    expect(screen.getByTestId("quick-class").textContent).toBe("Bache");
    expect(screen.getByText(/confianza de la detección 45 %/i)).toBeInTheDocument();
    expect(screen.getByText(/km 4,200/)).toBeInTheDocument();
    const clip = screen.getByTestId("quick-clip") as HTMLVideoElement;
    expect(clip.getAttribute("src")).toBe("http://x/v.mp4#t=11,13");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");

    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() =>
      expect(onDecide).toHaveBeenCalledWith({ id: "m1", decision: "confirmado", classCode: null }),
    );
    await waitFor(() => expect(screen.getByTestId("quick-class").textContent).toBe("Fisura longitudinal"));
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");

    fireEvent.keyDown(window, { key: "D" });
    await waitFor(() =>
      expect(onDecide).toHaveBeenLastCalledWith({ id: "m2", decision: "rechazado", classCode: null }),
    );
    await waitFor(() => expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2"));
  });

  it("1–4 cambian la clase (se guarda como corregida) y las flechas navegan sin decidir", async () => {
    const onDecide = vi.fn().mockResolvedValue(undefined);
    render(<QuickReview items={items} frameUrls={{}} videoUrls={{}} classes={CLASSES} onDecide={onDecide} />);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("quick-class").textContent).toBe("Fisura longitudinal");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.getByTestId("quick-class").textContent).toBe("Bache");
    expect(onDecide).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "3" });
    expect(screen.getByTestId("quick-class").textContent).toBe("Piel de cocodrilo");
    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() =>
      expect(onDecide).toHaveBeenCalledWith({ id: "m1", decision: "corregido", classCode: "piel_de_cocodrilo" }),
    );
  });

  it("en pantallas táctiles, deslizar a la derecha confirma y a la izquierda descarta", async () => {
    const onDecide = vi.fn().mockResolvedValue(undefined);
    render(<QuickReview items={items} frameUrls={{}} videoUrls={{}} classes={CLASSES} onDecide={onDecide} />);
    const card = screen.getByTestId("quick-card");
    fireEvent.pointerDown(card, { clientX: 100, pointerType: "touch" });
    fireEvent.pointerUp(card, { clientX: 260, pointerType: "touch" });
    await waitFor(() =>
      expect(onDecide).toHaveBeenCalledWith({ id: "m1", decision: "confirmado", classCode: null }),
    );
    await waitFor(() => expect(screen.getByTestId("quick-class").textContent).toBe("Fisura longitudinal"));
    fireEvent.pointerDown(card, { clientX: 300, pointerType: "touch" });
    fireEvent.pointerUp(card, { clientX: 120, pointerType: "touch" });
    await waitFor(() =>
      expect(onDecide).toHaveBeenLastCalledWith({ id: "m2", decision: "rechazado", classCode: null }),
    );
  });

  it("al terminar la bandeja lo dice", async () => {
    const onDecide = vi.fn().mockResolvedValue(undefined);
    render(<QuickReview items={[items[0]]} frameUrls={{}} videoUrls={{}} classes={CLASSES} onDecide={onDecide} />);
    fireEvent.keyDown(window, { key: "c" });
    expect(await screen.findByText(/Revisaste toda esta bandeja/)).toBeInTheDocument();
  });
});

describe("ZoneReview", () => {
  it("muestra 4 fotos representativas y aplica la decisión a toda la zona", async () => {
    const rows = [
      row("z1", { chainage_km: 1.0 }),
      row("z2", { chainage_km: 1.005, confidence: 0.97 }),
      row("z3", { chainage_km: 1.01 }),
      row("z4", { chainage_km: 1.015 }),
      row("z5", { chainage_km: 1.02 }),
    ];
    const zones = proposeZones(rows, 15);
    const onDecide = vi.fn().mockResolvedValue(undefined);
    render(<ZoneReview zones={zones} observations={rows} frameUrls={{}} maxGapM={15} onMaxGapChange={vi.fn()} onDecide={onDecide} />);
    fireEvent.click(screen.getByRole("button", { name: /Zona 1: Bache, 5 detecciones/ }));
    expect(screen.getAllByTestId("zone-photo")).toHaveLength(4);
    expect(screen.getByText(/km 1,000 → km 1,020/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar las 5 de la zona" }));
    await waitFor(() =>
      expect(onDecide).toHaveBeenCalledWith(
        expect.objectContaining({ observationIds: ["z1", "z2", "z3", "z4", "z5"] }),
        "confirmado",
        ["z1", "z3", "z5", "z2"],
      ),
    );
  });

  it("la distancia máxima entre detecciones se puede cambiar", () => {
    const onMaxGapChange = vi.fn();
    render(<ZoneReview zones={[]} observations={[]} frameUrls={{}} maxGapM={15} onMaxGapChange={onMaxGapChange} onDecide={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/Distancia máxima entre detecciones/), { target: { value: "25" } });
    expect(onMaxGapChange).toHaveBeenCalledWith(25);
  });
});

describe("ReviewPanel", () => {
  const rows = [
    row("a1", { confidence: 0.9, chainage_km: 3.5 }),
    row("a2", { confidence: 0.8, chainage_km: 4.5 }),
    row("m1", { confidence: 0.4, chainage_km: 4.6 }),
    row("b1", { confidence: 0.3, chainage_km: 4.7 }),
    row("v1", { confidence: 0.9, chainage_km: 4.8, validation_status: "confirmado" }),
  ];
  const handlers = () => ({
    onGridConfirm: vi.fn().mockResolvedValue(undefined),
    onQuickDecide: vi.fn().mockResolvedValue(undefined),
    onZoneDecide: vi.fn().mockResolvedValue(undefined),
    onCloseReview: vi.fn().mockResolvedValue(undefined),
    onOpenObservation: vi.fn(),
    signFrames: vi.fn().mockResolvedValue({}),
  });

  it("muestra las bandejas con su contador de pendientes y cómo se calcularon", () => {
    render(<ReviewPanel observations={rows} tiers={DEFAULT_TIERS} classes={CLASSES} videoUrls={{}} canClose {...handlers()} />);
    expect(screen.getByRole("tab", { name: /Alta.*2/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Media.*1/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Baja.*1/ })).toBeInTheDocument();
    expect(screen.getByText(/Cómo se calcularon las bandejas/)).toBeInTheDocument();
  });

  it("al tocar un km filtra las bandejas a ese tramo", () => {
    render(<ReviewPanel observations={rows} tiers={DEFAULT_TIERS} classes={CLASSES} videoUrls={{}} canClose {...handlers()} />);
    fireEvent.click(screen.getByRole("button", { name: "Kilómetro 4: 3 pendientes" }));
    expect(screen.getByRole("tab", { name: /Alta.*1/ })).toBeInTheDocument();
    expect(screen.getByText(/Mostrando solo el km 4/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ver todos los km" }));
    expect(screen.getByRole("tab", { name: /Alta.*2/ })).toBeInTheDocument();
  });

  it("cerrar revisión pide confirmación, explica qué pasa y lo registra", async () => {
    const h = handlers();
    render(<ReviewPanel observations={rows} tiers={DEFAULT_TIERS} classes={CLASSES} videoUrls={{}} canClose {...h} />);
    fireEvent.click(screen.getByRole("button", { name: "Cerrar revisión" }));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText(/4 detecciones sin revisar pasarán a «No revisado»/)).toBeInTheDocument();
    expect(within(dialog).getByText(/no entran en el informe ni en el dataset/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sí, cerrar la revisión" }));
    await waitFor(() => expect(h.onCloseReview).toHaveBeenCalled());
  });

  it("sin permiso no ofrece cerrar la revisión", () => {
    render(<ReviewPanel observations={rows} tiers={DEFAULT_TIERS} classes={CLASSES} videoUrls={{}} canClose={false} {...handlers()} />);
    expect(screen.queryByRole("button", { name: "Cerrar revisión" })).toBeNull();
  });
});
