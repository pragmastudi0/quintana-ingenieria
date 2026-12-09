import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProcessingRunsPanel } from "@/components/ProcessingRunsPanel";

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
});
