import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProcessingRunsPanel } from "@/components/ProcessingRunsPanel";

afterEach(() => {
  cleanup();
});

describe("ProcessingRunsPanel", () => {
  it("renders status labels, simulated disclaimer, error reason, actions, and history", () => {
    const onCancel = vi.fn().mockResolvedValue(undefined);
    const onRetry = vi.fn().mockResolvedValue(undefined);
    const onReprocess = vi.fn().mockResolvedValue(undefined);

    render(
      <ProcessingRunsPanel
        runs={[
          {
            id: "run-active",
            video_id: "vid-1",
            pipeline_version: "1.0",
            model_name: "mock",
            model_version: "0.1.0",
            is_simulated: true,
            license_status: "simulated",
            status: "procesando",
            started_at: null,
            completed_at: null,
            created_at: "2026-12-08T23:00:00Z",
          },
          {
            id: "run-err",
            video_id: "vid-1",
            pipeline_version: "1.0",
            model_name: "mock",
            model_version: "0.0.9",
            is_simulated: true,
            license_status: "simulated",
            status: "error_recuperable",
            started_at: null,
            completed_at: null,
            created_at: "2026-12-08T22:00:00Z",
          },
        ]}
        jobs={[
          {
            id: "job-1",
            run_id: "run-active",
            video_id: "vid-1",
            job_type: "extract_frames",
            segment_index: 0,
            segment_start_seconds: 0,
            segment_end_seconds: 120,
            status: "running",
            attempts: 1,
            max_attempts: 3,
            progress_pct: 40,
            error_message: null,
            locked_by: "docker-cpu-1",
          },
          {
            id: "job-2",
            run_id: "run-err",
            video_id: "vid-1",
            job_type: "validate_video",
            segment_index: 0,
            segment_start_seconds: 0,
            segment_end_seconds: 120,
            status: "failed",
            attempts: 3,
            max_attempts: 3,
            progress_pct: 0,
            error_message: "Timeout descargando desde Storage",
            locked_by: null,
          },
        ]}
        events={[
          {
            id: "ev-1",
            run_id: "run-active",
            from_status: "en_cola",
            to_status: "procesando",
            message: "Archivo validado en 5 tramos",
            created_at: "2026-12-08T23:01:00Z",
          },
        ]}
        videos={[
          {
            id: "vid-1",
            chapterIndex: 1,
            filename: "IMG_1001.MOV",
            sha256: "abcdef1234567890abcdef1234567890",
          },
        ]}
        busyRunId={null}
        onCancelRun={onCancel}
        onRetryRun={onRetry}
        onReprocessVideo={onReprocess}
      />,
    );

    expect(
      screen.getAllByText("Resultado simulado – no es una detección real"),
    ).toHaveLength(2);
    expect(
      screen.getAllByText("Procesando").length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Error recuperable")).toBeInTheDocument();
    expect(
      screen.getByText(/Timeout descargando desde Storage/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Archivo validado en 5 tramos/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onCancel).toHaveBeenCalledWith("run-active");

    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(onRetry).toHaveBeenCalledWith("run-err");

    fireEvent.click(screen.getByRole("button", { name: "Reprocesar" }));
    expect(onReprocess).toHaveBeenCalledWith("vid-1", "mock", "0.1.0");
  });

  it("renders GPS quality summary and paso_no_implementado without marking revision_pendiente", () => {
    render(
      <ProcessingRunsPanel
        runs={[
          {
            id: "run-stub",
            video_id: "vid-1",
            pipeline_version: "1.0",
            model_name: "mock",
            model_version: "0.1.0",
            is_simulated: true,
            license_status: "simulated",
            status: "paso_no_implementado",
            frames_extracted: 18,
            frames_discarded: 5,
            quality_summary: {
              gps_source: "gpx",
              gps_coverage_pct: 92.4,
              max_gps_gap_seconds: 3.5,
              gps_time_offset_seconds: -1.5,
              frames_extracted: 18,
              discarded_blur: 2,
              discarded_exposure: 1,
              discarded_stopped: 2,
            },
            started_at: null,
            completed_at: "2026-12-09T12:05:00Z",
            created_at: "2026-12-09T12:00:00Z",
          },
        ]}
        jobs={[
          {
            id: "job-detect-0",
            run_id: "run-stub",
            video_id: "vid-1",
            job_type: "detect_defects",
            segment_index: 0,
            segment_start_seconds: 0,
            segment_end_seconds: 120,
            status: "not_implemented",
            attempts: 1,
            max_attempts: 3,
            progress_pct: 0,
            error_message: "Paso no implementado todavía",
            locked_by: null,
          },
        ]}
        events={[
          {
            id: "ev-stub",
            run_id: "run-stub",
            from_status: "procesando",
            to_status: "paso_no_implementado",
            message: "Paso no implementado todavía: detección automática",
            created_at: "2026-12-09T12:05:00Z",
          },
        ]}
        videos={[
          {
            id: "vid-1",
            chapterIndex: 1,
            filename: "IMG_1001.MOV",
            sha256: "abcdef1234567890abcdef1234567890",
          },
        ]}
        busyRunId={null}
        onCancelRun={vi.fn()}
        onRetryRun={vi.fn()}
        onReprocessVideo={vi.fn()}
      />,
    );

    expect(
      screen.getAllByText("Paso no implementado todavía").length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("Revisión pendiente")).not.toBeInTheDocument();
    expect(
      screen.getByText("Resumen de calidad GPS y fotogramas"),
    ).toBeInTheDocument();
    expect(screen.getByText(/GPX externo/)).toBeInTheDocument();
    expect(screen.getByText(/92\.4%/)).toBeInTheDocument();
    expect(screen.getByText(/3\.5 s/)).toBeInTheDocument();
    expect(screen.getByText(/-1\.5 s/)).toBeInTheDocument();
    expect(screen.getByText(/2 movidos · 1 exposición · 2 detenido/)).toBeInTheDocument();
  });

  it("renders GPX out-of-range warning with ranges/offset and non-recoverable error without retry", () => {
    render(
      <ProcessingRunsPanel
        runs={[
          {
            id: "run-gpx-mismatch",
            video_id: "vid-1",
            pipeline_version: "1.0",
            model_name: "mock",
            model_version: "0.1.0",
            is_simulated: true,
            license_status: "simulated",
            status: "paso_no_implementado",
            frames_extracted: 12,
            frames_discarded: 0,
            quality_summary: {
              gps_source: "gpx",
              gps_sync_status: "no_overlap",
              gps_warning: "El GPX no coincide con el horario del video",
              video_time_range: {
                start: "2026-12-09T12:00:00Z",
                end: "2026-12-09T12:05:00Z",
              },
              gpx_time_range: {
                start: "2025-05-27T17:00:25Z",
                end: "2025-05-27T17:08:26Z",
              },
              suggested_offset_seconds: -48452375,
              gps_coverage_pct: 0,
              max_gps_gap_seconds: 300,
              gps_time_offset_seconds: 0,
              frames_extracted: 12,
              local_frames_bytes: 3145728,
              uploaded_evidence_bytes: 0,
              segments: {
                "0": { extracted: 12, discarded_blur: 0, discarded_exposure: 0, discarded_stopped: 0 },
              },
            },
            started_at: null,
            completed_at: "2026-12-09T12:05:00Z",
            created_at: "2026-12-09T12:00:00Z",
          },
          {
            id: "run-404",
            video_id: "vid-1",
            pipeline_version: "1.0",
            model_name: "mock",
            model_version: "0.2.0",
            is_simulated: true,
            license_status: "simulated",
            status: "error_no_recuperable",
            started_at: null,
            completed_at: "2026-12-09T12:06:00Z",
            created_at: "2026-12-09T12:05:00Z",
          },
        ]}
        jobs={[
          {
            id: "job-404",
            run_id: "run-404",
            video_id: "vid-1",
            job_type: "validate_video",
            segment_index: 0,
            segment_start_seconds: 0,
            segment_end_seconds: 120,
            status: "failed",
            attempts: 1,
            max_attempts: 3,
            progress_pct: 0,
            error_message: "Archivo de video inexistente en Storage: HTTP 404",
            locked_by: null,
          },
        ]}
        events={[]}
        videos={[
          {
            id: "vid-1",
            chapterIndex: 1,
            filename: "RP3404.mp4",
            sha256: "abcdef1234567890",
          },
        ]}
        busyRunId={null}
        onCancelRun={vi.fn()}
        onRetryRun={vi.fn()}
        onReprocessVideo={vi.fn()}
      />,
    );

    expect(
      screen.getByText("El GPX no coincide con el horario del video"),
    ).toBeInTheDocument();
    expect(screen.getByText(/2026-12-09T12:00:00Z/)).toBeInTheDocument();
    expect(screen.getByText(/2025-05-27T17:00:25Z/)).toBeInTheDocument();
    expect(screen.getByText(/-48452375 s/)).toBeInTheDocument();
    expect(screen.getByText(/Caché local: 3\.00 MB/)).toBeInTheDocument();
    expect(screen.getByText(/T0: 12/)).toBeInTheDocument();
    expect(screen.getByText("Error no recuperable")).toBeInTheDocument();
    expect(
      screen.getByText(/Archivo de video inexistente en Storage: HTTP 404/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reintentar" }),
    ).not.toBeInTheDocument();
  });

  it("muestra modelo, versión, umbral, license_status y aviso cuando cae a mock", () => {
    render(
      <ProcessingRunsPanel
        runs={[
          {
            id: "run-real",
            video_id: "vid-1",
            pipeline_version: "1.0",
            model_name: "rfdetr-small-rdd2022",
            model_version: "0.1.0-rdd2022",
            is_simulated: false,
            license_status: "internal_review",
            status: "revision_pendiente",
            quality_summary: {
              confidence_threshold: 0.25,
            },
            started_at: null,
            completed_at: null,
            created_at: "2026-12-10T01:00:00Z",
          },
          {
            id: "run-fallback",
            video_id: "vid-1",
            pipeline_version: "1.0",
            model_name: "mock",
            model_version: "0.1.0",
            is_simulated: true,
            license_status: "simulated",
            status: "revision_pendiente",
            quality_summary: {
              confidence_threshold: 0.5,
              detector_notice:
                "No existe MODEL_PATH=/app/models/rfdetr_rdd2022.onnx; la corrida usa detector simulado.",
            },
            started_at: null,
            completed_at: null,
            created_at: "2026-12-10T00:50:00Z",
          },
        ]}
        jobs={[]}
        events={[]}
        videos={[
          {
            id: "vid-1",
            chapterIndex: 1,
            filename: "RP3404.mp4",
            sha256: "abcdef1234567890",
          },
        ]}
        busyRunId={null}
        onCancelRun={vi.fn()}
        onRetryRun={vi.fn()}
        onReprocessVideo={vi.fn()}
      />,
    );

    expect(screen.getByText("rfdetr-small-rdd2022")).toBeInTheDocument();
    expect(screen.getByText(/0\.25/)).toBeInTheDocument();
    expect(screen.getByText("internal_review")).toBeInTheDocument();
    expect(
      screen.getByText("Resultado simulado – no es una detección real"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/No existe MODEL_PATH=.*usa detector simulado/),
    ).toBeInTheDocument();
  });
});
