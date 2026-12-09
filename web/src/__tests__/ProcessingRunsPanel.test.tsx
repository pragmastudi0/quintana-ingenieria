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
});
