import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChainageReferenceStep } from "@/components/ChainageReferenceStep";

const mockRpc = vi.fn();

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    rpc: mockRpc,
    storage: {
      from: () => ({
        upload: vi.fn().mockResolvedValue({ error: null }),
      }),
    },
  }),
}));

const SAMPLE_GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><trkseg>
  <trkpt lat="-31.420000" lon="-64.180000"><time>2026-12-09T10:00:00Z</time></trkpt>
  <trkpt lat="-31.419000" lon="-64.180000"><time>2026-12-09T10:00:30Z</time></trkpt>
  <trkpt lat="-31.411007" lon="-64.180000"><time>2026-12-09T10:01:10Z</time></trkpt>
  <trkpt lat="-31.402014" lon="-64.180000"><time>2026-12-09T10:02:00Z</time></trkpt>
</trkseg></trk></gpx>`;

describe("ChainageReferenceStep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRpc.mockResolvedValue({
      data: { id: "cal-1", version: 1 },
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("permite 1 o 2 mojones, muestra confianza y nunca aplica el desfase sugerido sin clic", async () => {
    const onApplyOffset = vi.fn();
    render(
      <ChainageReferenceStep
        orgId="org-1"
        surveyId="survey-1"
        surveyDirection="ascendente"
        gpsOffsetSeconds={0}
        gpxText={SAMPLE_GPX}
        videoUrl={null}
        videoFilename="RP3404-1-km.mp4"
        videoRecordedAtMs={null}
        primaryVideoId="vid-1"
        onApplySuggestedOffset={onApplyOffset}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Configurar mojones/i }));
    expect(
      screen.getByText(/El video no tiene hora de grabación embebida/i),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Mojón A km"), {
      target: { value: "10" },
    });
    fireEvent.change(screen.getByLabelText("Mojón A instante"), {
      target: { value: "00:00" },
    });

    expect(screen.getByText(/1 mojón \(f = 1\.0000\) · Confianza C/i)).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: /\+ Agregar mojón B/i }),
    );
    fireEvent.change(screen.getByLabelText("Mojón B km"), {
      target: { value: "11" },
    });
    fireEvent.change(screen.getByLabelText("Mojón B instante"), {
      target: { value: "00:40" },
    });

    expect(
      screen.getByText(/Confianza B entre A y B/i),
    ).toBeTruthy();
    expect(onApplyOffset).not.toHaveBeenCalled();

    const applyBtn = screen.getByRole("button", {
      name: /Aplicar desfase sugerido/i,
    });
    fireEvent.click(applyBtn);
    expect(onApplyOffset).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: /Guardar referencia de progresivas/i }),
    );
    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith(
        "save_survey_chainage_calibration",
        expect.objectContaining({
          p_survey_id: "survey-1",
          p_direction: "ascendente",
          p_sync_assumed_start: true,
        }),
      );
    });
  });
});
