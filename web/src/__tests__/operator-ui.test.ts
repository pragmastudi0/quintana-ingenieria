import { describe, expect, it } from "vitest";
import {
  INTERNAL_TERMS_PATTERN,
  displayGpxName,
  looksLikeEditedVideo,
  operatorNotices,
  operatorProgress,
} from "@/lib/operator-ui";
import type { ExistingRunRow, ProcessingJobRow } from "@/components/ProcessingRunsPanel";

function run(partial: Partial<ExistingRunRow> = {}): ExistingRunRow {
  return {
    id: "run-1",
    video_id: "vid-1",
    pipeline_version: "1.0",
    model_name: "rfdetr-small-rdd2022",
    model_version: "0.1.0-rdd2022",
    is_simulated: false,
    license_status: "internal_review",
    status: "procesando",
    started_at: "2026-12-10T12:00:00Z",
    completed_at: null,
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
    status: "queued",
    attempts: 0,
    max_attempts: 3,
    progress_pct: 0,
    error_message: null,
    locked_by: null,
    ...partial,
  };
}

describe("displayGpxName", () => {
  it("muestra el nombre original del GPX, sin el UUID delante", () => {
    expect(
      displayGpxName(
        "org/survey/gpx/9f552b7c-f532-4349-af91-6342f91f6fb5-E9601-1.gpx",
      ),
    ).toBe("E9601-1.gpx");
    expect(displayGpxName("org/survey/ruta.gpx")).toBe("ruta.gpx");
    expect(displayGpxName(null)).toBeNull();
  });
});

describe("looksLikeEditedVideo", () => {
  it("detecta el nombre terminado en _km", () => {
    expect(looksLikeEditedVideo({ filename: "E96-1_km.mp4" })).toBe(true);
    expect(looksLikeEditedVideo({ filename: "RP34_KM.MOV" })).toBe(true);
  });
  it("detecta un video sin hora de grabación y recodificado", () => {
    expect(
      looksLikeEditedVideo({ filename: "a.mp4", recordedAt: null, codec: "mpeg4" }),
    ).toBe(true);
  });
  it("no marca el original del teléfono", () => {
    expect(
      looksLikeEditedVideo({
        filename: "IMG_0001.MOV",
        recordedAt: "2026-12-10T12:00:00Z",
        codec: "hevc",
      }),
    ).toBe(false);
    expect(
      looksLikeEditedVideo({ filename: "IMG_0002.MOV", recordedAt: null, codec: "hevc" }),
    ).toBe(false);
    expect(looksLikeEditedVideo({ filename: "IMG_0003.MOV" })).toBe(false);
  });
});

describe("operatorProgress", () => {
  const now = Date.parse("2026-12-10T12:10:00Z");

  it("sin corridas no hay progreso", () => {
    expect(operatorProgress([], [], now).stage).toBe("sin_procesar");
  });

  it("recién encolado: Subido, 0 %", () => {
    const p = operatorProgress(
      [run({ status: "en_cola", started_at: null })],
      [job({ job_type: "validate_video", status: "queued" })],
      now,
    );
    expect(p.stage).toBe("subido");
    expect(p.label).toBe("Subido");
    expect(p.pct).toBe(0);
  });

  it("extrayendo fotogramas: Preparando", () => {
    const p = operatorProgress(
      [run({ status: "procesando" })],
      [
        job({ job_type: "validate_video", status: "completed" }),
        job({ job_type: "extract_frames", segment_index: 0, status: "completed" }),
        job({ job_type: "extract_frames", segment_index: 1, status: "running" }),
      ],
      now,
    );
    expect(p.stage).toBe("preparando");
    expect(p.label).toBe("Preparando");
    expect(p.pct).toBeGreaterThan(5);
    expect(p.pct).toBeLessThan(45);
  });

  it("detectando: Analizando, con tiempo restante estimado", () => {
    const p = operatorProgress(
      [run({ status: "procesando" })],
      [
        job({ job_type: "validate_video", status: "completed" }),
        job({ job_type: "extract_frames", segment_index: 0, status: "completed" }),
        job({ job_type: "extract_frames", segment_index: 1, status: "completed" }),
        job({ job_type: "detect_defects", segment_index: 0, status: "completed" }),
        job({ job_type: "detect_defects", segment_index: 1, status: "running" }),
      ],
      now,
    );
    expect(p.stage).toBe("analizando");
    expect(p.label).toBe("Analizando");
    expect(p.pct).toBeGreaterThanOrEqual(70);
    expect(p.pct).toBeLessThan(100);
    expect(p.etaSeconds).not.toBeNull();
    expect(p.etaSeconds as number).toBeGreaterThan(0);
  });

  it("el video rotulado y el recálculo no cuentan para el avance", () => {
    const p = operatorProgress(
      [run({ status: "revision_pendiente", detections_count: 4 })],
      [
        job({ job_type: "validate_video", status: "completed" }),
        job({ job_type: "extract_frames", status: "completed" }),
        job({ job_type: "detect_defects", status: "completed" }),
        job({ job_type: "render_labeled_video", status: "queued" }),
      ],
      now,
    );
    expect(p.stage).toBe("listo");
    expect(p.label).toBe("Listo");
    expect(p.pct).toBe(100);
    expect(p.detections).toBe(4);
  });

  it("suma los deterioros de la última corrida de cada video", () => {
    const p = operatorProgress(
      [
        run({ id: "new", status: "revision_pendiente", detections_count: 7, created_at: "2026-12-10T13:00:00Z" }),
        run({ id: "old", status: "revision_pendiente", detections_count: 99, created_at: "2026-12-09T13:00:00Z" }),
        run({ id: "other", video_id: "vid-2", status: "revision_pendiente", detections_count: 3 }),
      ],
      [],
      now,
    );
    expect(p.detections).toBe(10);
  });

  it("una corrida con error se informa como error", () => {
    const p = operatorProgress([run({ status: "error_recuperable" })], [], now);
    expect(p.stage).toBe("error");
  });
});

describe("operatorNotices", () => {
  it("video sin hora de grabación: aviso accionable en lenguaje simple", () => {
    const notices = operatorNotices({
      videos: [{ id: "vid-1", filename: "IMG_0001.MOV", recordedAt: null, codec: "hevc" }],
      runs: [run({ status: "revision_pendiente" })],
      hasGpx: true,
    });
    expect(notices.map((n) => n.text)).toContain(
      "Este video no tiene la hora de grabación. Revisá en el mapa que los puntos coincidan; si están corridos, ajustá el desfase.",
    );
  });

  it("video editado: sugiere subir el original sin procesar", () => {
    const notices = operatorNotices({
      videos: [{ id: "vid-1", filename: "E96-1_km.mp4", recordedAt: null, codec: "mpeg4" }],
      runs: [],
      hasGpx: true,
    });
    expect(notices.some((n) => /subí el original del teléfono, sin procesar/.test(n.text))).toBe(true);
  });

  it("GPX que no coincide con el horario: propone el desfase sugerido", () => {
    const notices = operatorNotices({
      videos: [{ id: "vid-1", filename: "IMG_1.MOV", recordedAt: "2026-12-10T12:00:00Z", codec: "hevc" }],
      runs: [
        run({
          status: "revision_pendiente",
          quality_summary: {
            gps_sync_status: "no_overlap",
            gps_warning: "El GPX no coincide con el horario del video",
            suggested_offset_seconds: -10800,
          },
        }),
      ],
      hasGpx: true,
    });
    const n = notices.find((x) => x.id === "gpx_no_overlap");
    expect(n?.text).toMatch(/El GPX no coincide con la hora del video/);
    expect(n?.suggestedOffsetSeconds).toBe(-10800);
  });

  it("sin GPX: avisa que no habrá mapa ni progresivas", () => {
    const notices = operatorNotices({
      videos: [{ id: "vid-1", filename: "IMG_1.MOV", recordedAt: "2026-12-10T12:00:00Z", codec: "hevc" }],
      runs: [],
      hasGpx: false,
    });
    expect(notices.some((n) => n.id === "sin_gpx")).toBe(true);
  });

  it("ningún aviso usa términos internos", () => {
    const notices = operatorNotices({
      videos: [{ id: "vid-1", filename: "E96-1_km.mp4", recordedAt: null, codec: "mpeg4" }],
      runs: [
        run({ status: "error_no_recuperable" }),
        run({ id: "r2", status: "error_recuperable", quality_summary: { gps_warning: "Cobertura GPS baja" } }),
      ],
      hasGpx: false,
    });
    for (const n of notices) expect(n.text).not.toMatch(INTERNAL_TERMS_PATTERN);
  });
});
