"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ChainageReferenceStep,
  type CalibrationMilestoneRow,
  type CalibrationVersionRow,
} from "@/components/ChainageReferenceStep";
import {
  ProcessingRunsPanel,
  isAnyRunActive,
  type ExistingRunRow,
  type ProcessingEventRow,
  type ProcessingJobRow,
  type VideoDerivativeSummary,
} from "@/components/ProcessingRunsPanel";
import type { ChainageDirection } from "@/lib/chainage";
import {
  DEFAULT_PAVEMENT_MODEL_NAME,
  DEFAULT_PAVEMENT_MODEL_VERSION,
  PILOT_WARNING_BANNER,
} from "@/lib/domain";
import { createClient } from "@/lib/supabase/client";
import { getSupabaseEnv } from "@/lib/supabase/env";
import {
  buildVideoStoragePath,
  createResumableVideoUpload,
  getSupabaseTusEndpoint,
  type ResumableUploadHandle,
} from "@/lib/tus-upload";
import {
  formatBytes,
  formatDuration,
  readBrowserVideoMetadata,
  readMp4CreationTimeMs,
  sortAndAssignChapters,
} from "@/lib/video-files";
import {
  buildGpxStoragePath,
  buildSurveyVideoInsert,
  GPX_UPLOAD_OPTIONS,
  SURVEY_VIDEO_UPLOADED_UPDATE,
} from "@/lib/upload-rows";

export interface ExistingVideoRow {
  id: string;
  chapter_index: number;
  recording_group_id: string | null;
  original_filename: string;
  file_size_bytes: number;
  sha256?: string | null;
  duration_seconds: number | null;
  width: number | null;
  height: number | null;
  storage_path: string;
  upload_status: string;
}

interface UploadItemState {
  id: string;
  chapterIndex: number;
  recordingGroupId: string | null;
  filename: string;
  fileSizeBytes: number;
  sha256: string | null;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  storagePath: string;
  bytesUploaded: number;
  status: "uploading" | "paused" | "uploaded" | "error";
  errorMessage: string | null;
}

export interface SurveyQualityConfig {
  min_blur_variance?: number;
  min_brightness_mean?: number;
  max_brightness_mean?: number;
  max_overexposed_ratio?: number;
}

interface SurveyUploadWorkspaceProps {
  orgId: string;
  surveyId: string;
  initialDirection?: ChainageDirection;
  initialVideos: ExistingVideoRow[];
  initialRuns: ExistingRunRow[];
  initialJobs?: ProcessingJobRow[];
  initialEvents?: ProcessingEventRow[];
  initialCalibrations?: CalibrationVersionRow[];
  initialDerivatives?: VideoDerivativeSummary[];
  initialGpsSource?: string;
  initialExternalGpsPath?: string | null;
  initialGpxText?: string | null;
  initialPrimaryVideoUrl?: string | null;
  /** Video que corresponde a initialPrimaryVideoUrl (auditoría A-04). */
  initialPrimaryVideoId?: string | null;
  initialGpsTimeOffsetSeconds?: number;
  initialQualityConfig?: SurveyQualityConfig;
}

function generateUuid(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}

export function SurveyUploadWorkspace({
  orgId,
  surveyId,
  initialDirection = "ascendente",
  initialVideos,
  initialRuns,
  initialJobs = [],
  initialEvents = [],
  initialCalibrations = [],
  initialDerivatives = [],
  initialGpsSource = "none",
  initialExternalGpsPath = null,
  initialGpxText = null,
  initialPrimaryVideoUrl = null,
  initialPrimaryVideoId = null,
  initialGpsTimeOffsetSeconds = 0,
  initialQualityConfig = {},
}: SurveyUploadWorkspaceProps) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const handlesRef = useRef<Map<string, ResumableUploadHandle>>(new Map());
  const localFilesRef = useRef<Map<string, File>>(new Map());

  const [videos, setVideos] = useState<UploadItemState[]>(() =>
    initialVideos.map((v) => ({
      id: v.id,
      chapterIndex: v.chapter_index,
      recordingGroupId: v.recording_group_id,
      filename: v.original_filename,
      fileSizeBytes: v.file_size_bytes,
      sha256: v.sha256 ?? null,
      durationSeconds: v.duration_seconds,
      width: v.width,
      height: v.height,
      storagePath: v.storage_path,
      bytesUploaded: v.upload_status === "uploaded" ? v.file_size_bytes : 0,
      status:
        v.upload_status === "uploaded"
          ? "uploaded"
          : v.upload_status === "failed"
            ? "error"
            : "paused",
      errorMessage: null,
    })),
  );
  const [runs, setRuns] = useState<ExistingRunRow[]>(initialRuns);
  const [jobs, setJobs] = useState<ProcessingJobRow[]>(initialJobs);
  const [events, setEvents] = useState<ProcessingEventRow[]>(initialEvents);
  const [calibrations, setCalibrations] =
    useState<CalibrationVersionRow[]>(initialCalibrations);
  const [derivatives, setDerivatives] =
    useState<VideoDerivativeSummary[]>(initialDerivatives);
  const [gpxText, setGpxText] = useState<string | null>(initialGpxText);
  const [localVideoObjectUrl, setLocalVideoObjectUrl] = useState<string | null>(
    null,
  );
  const [videoRecordedAtMs, setVideoRecordedAtMs] = useState<number | null>(null);
  // Auditoría A-04: id del video que se muestra para marcar mojones (local o ya subido).
  const previewFileRef = useRef<File | null>(null);
  const [localPreviewVideoId, setLocalPreviewVideoId] = useState<string | null>(null);
  const [gpsSource, setGpsSource] = useState<string>(initialGpsSource);
  const [externalGpsPath, setExternalGpsPath] = useState<string | null>(
    initialExternalGpsPath,
  );
  const [gpsOffsetInput, setGpsOffsetInput] = useState<string>(
    String(initialGpsTimeOffsetSeconds),
  );
  const [isSavingGps, setIsSavingGps] = useState(false);
  const [gpsNotice, setGpsNotice] = useState<string | null>(null);
  const [showQualitySettings, setShowQualitySettings] = useState(false);
  const [minBlurVariance, setMinBlurVariance] = useState(
    String(initialQualityConfig.min_blur_variance ?? 30),
  );
  const [minBrightnessMean, setMinBrightnessMean] = useState(
    String(initialQualityConfig.min_brightness_mean ?? 22),
  );
  const [maxBrightnessMean, setMaxBrightnessMean] = useState(
    String(initialQualityConfig.max_brightness_mean ?? 225),
  );
  const [maxOverexposedRatio, setMaxOverexposedRatio] = useState(
    String(initialQualityConfig.max_overexposed_ratio ?? 0.35),
  );
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [isPreparingFiles, setIsPreparingFiles] = useState(false);
  const [isStartingProcessing, setIsStartingProcessing] = useState(false);
  const [busyRunId, setBusyRunId] = useState<string | null>(null);

  const hasUploadedVideo = videos.some((v) => v.status === "uploaded");
  const hasActiveUpload = videos.some((v) => v.status === "uploading");

  const refreshProcessingState = useCallback(async () => {
    const supabase = createClient();

    const [
      { data: freshVideos },
      { data: freshRuns },
      { data: freshDerivatives },
      { data: freshCalibrations },
    ] = await Promise.all([
      supabase
        .from("survey_videos")
        .select("id, sha256, duration_seconds, width, height")
        .eq("survey_id", surveyId),
      supabase
        .from("processing_runs")
        .select(
          "id, video_id, pipeline_version, model_name, model_version, is_simulated, license_status, status, frames_extracted, frames_discarded, detections_count, processing_ms_total, avg_ms_per_frame, quality_summary, started_at, completed_at, created_at",
        )
        .eq("survey_id", surveyId)
        .order("created_at", { ascending: false }),
      supabase
        .from("video_derivatives")
        .select(
          "id, run_id, source_video_id, source_sha256, calibration_id, derivative_type, storage_path, sha256, file_size_bytes, width, height, duration_seconds, crf, encoding_ms, created_at",
        )
        .eq("survey_id", surveyId)
        .order("created_at", { ascending: false }),
      supabase
        .from("survey_chainage_calibrations")
        .select(
          "id, version, is_active, direction, calibration_mode, correction_factor, gps_time_offset_seconds, suggested_offset_seconds, sync_assumed_start, warnings, route_comparison, created_at, survey_reference_milestones(id, slot, km, method, video_time_seconds, ahead_offset_meters, track_distance_m, snapshot_storage_path, snapshot_sha256)",
        )
        .eq("survey_id", surveyId)
        .order("version", { ascending: false }),
    ]);

    if (Array.isArray(freshCalibrations)) {
      const mapped = freshCalibrations.map((c: Record<string, unknown>) => ({
        ...(c as unknown as CalibrationVersionRow),
        warnings: Array.isArray(c.warnings) ? (c.warnings as string[]) : [],
        milestones: Array.isArray(c.survey_reference_milestones)
          ? (c.survey_reference_milestones as CalibrationMilestoneRow[])
          : [],
      }));
      setCalibrations(mapped);
    }

    if (Array.isArray(freshDerivatives)) {
      const signed = await Promise.all(
        (freshDerivatives as VideoDerivativeSummary[]).map(async (d) => {
          const { data: urlData } = await supabase.storage
            .from("survey-derivatives")
            .createSignedUrl(d.storage_path, 3600);
          return {
            ...d,
            signed_url: urlData?.signedUrl ?? null,
          };
        }),
      );
      setDerivatives(signed);
    }

    if (Array.isArray(freshVideos)) {
      const videoMetaMap = new Map(
        freshVideos.map(
          (v: {
            id: string;
            sha256: string | null;
            duration_seconds: number | null;
            width: number | null;
            height: number | null;
          }) => [v.id, v],
        ),
      );
      setVideos((prev) =>
        prev.map((item) => {
          const fresh = videoMetaMap.get(item.id);
          if (!fresh) return item;
          return {
            ...item,
            sha256: fresh.sha256 ?? item.sha256,
            durationSeconds: fresh.duration_seconds ?? item.durationSeconds,
            width: fresh.width ?? item.width,
            height: fresh.height ?? item.height,
          };
        }),
      );
    }

    if (Array.isArray(freshRuns)) {
      setRuns(freshRuns as ExistingRunRow[]);
      const runIds = freshRuns.map((r: { id: string }) => r.id);
      if (runIds.length > 0) {
        const [{ data: freshJobs }, { data: freshEvents }] = await Promise.all([
          supabase
            .from("processing_jobs")
            .select(
              "id, run_id, video_id, job_type, segment_index, segment_start_seconds, segment_end_seconds, status, attempts, max_attempts, progress_pct, error_message, locked_by",
            )
            .in("run_id", runIds)
            .order("segment_index", { ascending: true }),
          supabase
            .from("processing_events")
            .select("id, run_id, from_status, to_status, message, created_at")
            .in("run_id", runIds)
            .order("created_at", { ascending: true }),
        ]);
        if (Array.isArray(freshJobs)) {
          setJobs(freshJobs as ProcessingJobRow[]);
        }
        if (Array.isArray(freshEvents)) {
          setEvents(freshEvents as ProcessingEventRow[]);
        }
      }
    }
  }, [surveyId]);

  useEffect(() => {
    if (!isAnyRunActive(runs, jobs)) return;
    const timer = setInterval(() => {
      void refreshProcessingState();
    }, 2000);
    return () => clearInterval(timer);
  }, [runs, jobs, refreshProcessingState]);

  useEffect(() => {
    return () => {
      if (localVideoObjectUrl) {
        URL.revokeObjectURL(localVideoObjectUrl);
      }
    };
  }, [localVideoObjectUrl]);

  function updateVideoState(
    videoId: string,
    patch: Partial<UploadItemState>,
  ) {
    setVideos((prev) =>
      prev.map((item) => (item.id === videoId ? { ...item, ...patch } : item)),
    );
  }

  async function startTusUploadForItem(item: UploadItemState, file: File) {
    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session?.access_token) {
      updateVideoState(item.id, {
        status: "error",
        errorMessage: "Sesión expirada. Iniciá sesión nuevamente para reanudar.",
      });
      return;
    }

    const { url: supabaseUrl } = getSupabaseEnv();
    const endpoint = getSupabaseTusEndpoint(supabaseUrl);
    const fingerprintKey = `${surveyId}:${item.id}:${file.name}:${file.size}:${file.lastModified}`;

    updateVideoState(item.id, { status: "uploading", errorMessage: null });

    const handle = createResumableVideoUpload({
      file,
      filename: item.filename,
      mimeType: file.type || "video/mp4",
      objectPath: item.storagePath,
      endpoint,
      accessToken: session.access_token,
      fingerprintKey,
      onProgress(bytesUploaded) {
        updateVideoState(item.id, { bytesUploaded, status: "uploading" });
      },
      async onSuccess() {
        handlesRef.current.delete(item.id);
        const { error: updateError } = await supabase
          .from("survey_videos")
          .update(SURVEY_VIDEO_UPLOADED_UPDATE)
          .eq("id", item.id);

        if (updateError) {
          updateVideoState(item.id, {
            status: "error",
            errorMessage: `Archivo subido, pero falló el registro: ${updateError.message}`,
          });
          return;
        }

        updateVideoState(item.id, {
          bytesUploaded: item.fileSizeBytes,
          status: "uploaded",
          errorMessage: null,
        });
        router.refresh();
      },
      onError(err) {
        updateVideoState(item.id, {
          status: "paused",
          errorMessage: `Carga pausada por error de red: ${err.message}. Podés reanudar sin perder lo subido.`,
        });
      },
    });

    handlesRef.current.set(item.id, handle);
    await handle.start();
  }

  async function handleFilesSelected(selected: File[]) {
    if (selected.length === 0) return;
    setGlobalError(null);
    setIsPreparingFiles(true);

    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        setGlobalError("Tu sesión expiró. Volvé a iniciar sesión.");
        return;
      }

      let currentVideos = videos;
      const maxChapter = currentVideos.reduce(
        (max, v) => Math.max(max, v.chapterIndex),
        0,
      );
      const assigned = sortAndAssignChapters(selected, maxChapter + 1);

      for (const entry of assigned) {
        // Si ya existe un video pausado con el mismo nombre y tamaño, reanudamos ese registro.
        const resumableExisting = currentVideos.find(
          (v) =>
            v.status !== "uploaded" &&
            v.filename === entry.file.name &&
            v.fileSizeBytes === entry.file.size,
        );

        const meta = await readBrowserVideoMetadata(entry.file);
        const recordedAt = await readMp4CreationTimeMs(entry.file);
        if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
          if (previewFileRef.current === null) previewFileRef.current = entry.file;
          setLocalVideoObjectUrl((prev) => prev ?? URL.createObjectURL(entry.file));
        }
        setVideoRecordedAtMs((prev) => prev ?? recordedAt);

        if (resumableExisting) {
          if (previewFileRef.current === entry.file) {
            setLocalPreviewVideoId(resumableExisting.id);
          }
          localFilesRef.current.set(resumableExisting.id, entry.file);
          updateVideoState(resumableExisting.id, {
            durationSeconds:
              meta.durationSeconds ?? resumableExisting.durationSeconds,
            width: meta.width ?? resumableExisting.width,
            height: meta.height ?? resumableExisting.height,
          });
          await startTusUploadForItem(resumableExisting, entry.file);
          continue;
        }

        const videoId = generateUuid();
        if (previewFileRef.current === entry.file) setLocalPreviewVideoId(videoId);
        const storagePath = buildVideoStoragePath(
          orgId,
          surveyId,
          videoId,
          entry.file.name,
        );

        const { error: insertError } = await supabase
          .from("survey_videos")
          .insert(
            buildSurveyVideoInsert({
              id: videoId,
              orgId,
              surveyId,
              chapterIndex: entry.chapterIndex,
              recordingGroupId: entry.recordingGroupId,
              storagePath,
              file: entry.file,
              uploadedBy: user.id,
            }),
          );

        if (insertError) {
          setGlobalError(
            `No se pudo registrar ${entry.file.name}: ${insertError.message}`,
          );
          continue;
        }

        const newItem: UploadItemState = {
          id: videoId,
          chapterIndex: entry.chapterIndex,
          recordingGroupId: entry.recordingGroupId,
          filename: entry.file.name,
          fileSizeBytes: entry.file.size,
          sha256: null,
          durationSeconds: meta.durationSeconds,
          width: meta.width,
          height: meta.height,
          storagePath,
          bytesUploaded: 0,
          status: "uploading",
          errorMessage: null,
        };

        localFilesRef.current.set(videoId, entry.file);
        currentVideos = [...currentVideos, newItem];
        setVideos((prev) => [...prev, newItem]);
        await startTusUploadForItem(newItem, entry.file);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Error inesperado al cargar el video.";
      setGlobalError(msg);
    } finally {
      setIsPreparingFiles(false);
    }
  }

  async function handlePause(videoId: string) {
    const handle = handlesRef.current.get(videoId);
    if (handle) {
      await handle.pause();
    }
    updateVideoState(videoId, { status: "paused" });
  }

  async function handleResume(item: UploadItemState) {
    const file = localFilesRef.current.get(item.id);
    if (!file) {
      setGlobalError(
        `Para reanudar "${item.filename}" después de recargar la página, volvé a seleccionar el mismo archivo desde tu dispositivo: TUS continuará desde el último fragmento guardado.`,
      );
      fileInputRef.current?.click();
      return;
    }

    await startTusUploadForItem(item, file);
  }

  async function handleGpsFileSelected(file: File | null) {
    if (!file) return;
    setGlobalError(null);
    setGpsNotice(null);
    setIsSavingGps(true);

    try {
      const supabase = createClient();
      const storagePath = buildGpxStoragePath(orgId, surveyId, file.name);
      const nextSource = "gpx";

      const { error: uploadError } = await supabase.storage
        .from("survey-gps")
        .upload(storagePath, file, GPX_UPLOAD_OPTIONS);
      if (uploadError) {
        setGlobalError(`No se pudo subir el archivo GPS: ${uploadError.message}`);
        return;
      }

      const { error: updateError } = await supabase
        .from("surveys")
        .update({
          external_gps_path: storagePath,
          gps_source: nextSource,
        })
        .eq("id", surveyId);

      if (updateError) {
        setGlobalError(`GPS subido, pero falló el vínculo: ${updateError.message}`);
        return;
      }

      setExternalGpsPath(storagePath);
      setGpsSource(nextSource);
      try {
        const text = await file.text();
        setGpxText(text);
      } catch {
        // Ignore if file.text() unavailable in mocked browser
      }
      setGpsNotice(`Archivo ${file.name} vinculado (${nextSource.toUpperCase()}).`);
      router.refresh();
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : "Error inesperado al subir GPS.",
      );
    } finally {
      setIsSavingGps(false);
    }
  }

  async function handleSaveGpsOffset() {
    setGlobalError(null);
    setGpsNotice(null);
    const parsedOffset = Number.parseFloat(gpsOffsetInput);
    if (!Number.isFinite(parsedOffset)) {
      setGlobalError("Ingresá un desfase válido en segundos (p. ej. 0, -2.5, 4).");
      return;
    }

    setIsSavingGps(true);
    try {
      const supabase = createClient();
      const { error } = await supabase
        .from("surveys")
        .update({ gps_time_offset_seconds: parsedOffset })
        .eq("id", surveyId);

      if (error) {
        setGlobalError(`No se pudo guardar el desfase GPS: ${error.message}`);
        return;
      }
      setGpsNotice(
        `Desfase actualizado a ${parsedOffset} s. Si ya procesaste el video, usá "Reprocesar" para aplicar el nuevo ajuste.`,
      );
      router.refresh();
    } finally {
      setIsSavingGps(false);
    }
  }

  async function handleSaveQualityConfig() {
    setGlobalError(null);
    setGpsNotice(null);
    const blur = Number.parseFloat(minBlurVariance);
    const minBri = Number.parseFloat(minBrightnessMean);
    const maxBri = Number.parseFloat(maxBrightnessMean);
    const maxOver = Number.parseFloat(maxOverexposedRatio);

    if (
      !Number.isFinite(blur) ||
      !Number.isFinite(minBri) ||
      !Number.isFinite(maxBri) ||
      !Number.isFinite(maxOver) ||
      blur < 0 ||
      minBri < 0 ||
      maxBri > 255 ||
      minBri >= maxBri ||
      maxOver < 0 ||
      maxOver > 1
    ) {
      setGlobalError(
        "Revisá los umbrales de calidad: brillo entre 0 y 255 (mín < máx) y proporción sobreexpuesta entre 0 y 1.",
      );
      return;
    }

    setIsSavingGps(true);
    try {
      const supabase = createClient();
      const { error } = await supabase
        .from("surveys")
        .update({
          quality_config: {
            min_blur_variance: blur,
            min_brightness_mean: minBri,
            max_brightness_mean: maxBri,
            max_overexposed_ratio: maxOver,
          },
        })
        .eq("id", surveyId);

      if (error) {
        setGlobalError(`No se pudieron guardar los umbrales: ${error.message}`);
        return;
      }
      setGpsNotice("Umbrales de desenfoque y exposición guardados para próximas corridas.");
      router.refresh();
    } finally {
      setIsSavingGps(false);
    }
  }

  async function handleStartProcessing() {
    setGlobalError(null);
    setIsStartingProcessing(true);

    try {
      const supabase = createClient();
      const { data, error } = await supabase.rpc("start_survey_processing", {
        p_survey_id: surveyId,
        p_model_name: DEFAULT_PAVEMENT_MODEL_NAME,
        p_model_version: DEFAULT_PAVEMENT_MODEL_VERSION,
        p_pipeline_version: "1.0",
      });

      if (error) {
        setGlobalError(error.message);
        return;
      }

      if (Array.isArray(data)) {
        setRuns(data as ExistingRunRow[]);
      }
      await refreshProcessingState();
      router.refresh();
    } catch {
      setGlobalError("Error inesperado al encolar el procesamiento.");
    } finally {
      setIsStartingProcessing(false);
    }
  }

  async function handleCancelRun(runId: string) {
    setGlobalError(null);
    setBusyRunId(runId);
    try {
      const supabase = createClient();
      const { error } = await supabase.rpc("cancel_processing_run", {
        p_run_id: runId,
        p_reason: "Cancelado por el usuario",
      });
      if (error) {
        setGlobalError(error.message);
        return;
      }
      await refreshProcessingState();
    } finally {
      setBusyRunId(null);
    }
  }

  async function handleRetryRun(runId: string) {
    setGlobalError(null);
    setBusyRunId(runId);
    try {
      const supabase = createClient();
      const { error } = await supabase.rpc("retry_processing_run", {
        p_run_id: runId,
      });
      if (error) {
        setGlobalError(error.message);
        return;
      }
      await refreshProcessingState();
    } finally {
      setBusyRunId(null);
    }
  }

  async function handleReprocessVideo(
    videoId: string,
    modelName: string,
    modelVersion: string,
  ) {
    setGlobalError(null);
    setBusyRunId(videoId);
    try {
      const supabase = createClient();
      const safeModelName =
        modelName === "mock" ? DEFAULT_PAVEMENT_MODEL_NAME : modelName;
      const safeModelVersion =
        modelName === "mock" ? DEFAULT_PAVEMENT_MODEL_VERSION : modelVersion;
      const { error } = await supabase.rpc("reprocess_survey_video", {
        p_video_id: videoId,
        p_model_name: safeModelName,
        p_model_version: safeModelVersion,
        p_pipeline_version: "1.0",
      });
      if (error) {
        setGlobalError(error.message);
        return;
      }
      await refreshProcessingState();
    } finally {
      setBusyRunId(null);
    }
  }

  // Auditoría A-04: los mojones se anclan al video que se ve, no al primero de la lista.
  const referenceVideoId = localVideoObjectUrl ? localPreviewVideoId : initialPrimaryVideoId;

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-[#DFDBD2] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Paso 2 · Carga directa reanudable (TUS)
            </p>
            <h2 className="mt-1 text-lg font-semibold text-[#162328]">
              Videos del relevamiento
            </h2>
          </div>
          <span className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-900">
            {PILOT_WARNING_BANNER}
          </span>
        </div>

        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const droppedFiles = Array.from(e.dataTransfer.files);
            void handleFilesSelected(droppedFiles);
          }}
          className="mt-4 rounded-xl border-2 border-dashed border-[#C9C4B8] bg-[#FAF9F6] p-8 text-center"
        >
          <p className="text-sm font-medium text-[#162328]">
            Arrastrá tus videos acá o elegilos desde el dispositivo
          </p>
          <p className="mt-1 text-xs text-[#526066]">
            MP4 o MOV · El archivo sube directo a Supabase Storage (fragmentos
            de 6 MiB, nunca pasa por Vercel). Si se corta la conexión, podés
            reanudar sin empezar de cero.
          </p>
          <input
            id="video-file-input"
            ref={fileInputRef}
            type="file"
            accept="video/mp4,video/quicktime,.mp4,.mov"
            multiple
            onChange={(e) => {
              const selectedFiles = Array.from(e.target.files ?? []);
              e.target.value = "";
              void handleFilesSelected(selectedFiles);
            }}
            className="sr-only"
          />
          <label
            htmlFor="video-file-input"
            className="mt-4 inline-block cursor-pointer rounded-lg bg-[#0F3D4C] px-4 py-2 text-sm font-medium text-white hover:bg-[#0B2E39]"
          >
            {isPreparingFiles ? "Preparando archivos..." : "Seleccionar video(s)"}
          </label>
        </div>

        {globalError && (
          <p
            role="alert"
            className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700"
          >
            {globalError}
          </p>
        )}

        <div className="mt-6 space-y-3">
          {videos.map((item) => {
            const pct =
              item.fileSizeBytes > 0
                ? Math.min(
                    100,
                    Math.round((item.bytesUploaded / item.fileSizeBytes) * 100),
                  )
                : 0;

            return (
              <div
                key={item.id}
                className="rounded-xl border border-[#E3DFD6] bg-[#FAF9F6] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-[#0F3D4C]/10 px-2 py-0.5 text-xs font-semibold text-[#0F3D4C]">
                        Cap. {item.chapterIndex}
                      </span>
                      <span className="font-medium text-[#162328]">
                        {item.filename}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#526066]">
                      Tamaño: {formatBytes(item.fileSizeBytes)} · Duración:{" "}
                      {formatDuration(item.durationSeconds)}
                      {item.width && item.height
                        ? ` · ${item.width}×${item.height}`
                        : ""}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {item.status === "uploading" && (
                      <button
                        type="button"
                        onClick={() => void handlePause(item.id)}
                        className="rounded-lg border border-[#C9C4B8] bg-white px-3 py-1 text-xs font-medium text-[#162328] hover:bg-[#F1EFE9]"
                      >
                        Pausar
                      </button>
                    )}
                    {(item.status === "paused" || item.status === "error") && (
                      <button
                        type="button"
                        onClick={() => void handleResume(item)}
                        className="rounded-lg bg-[#0F3D4C] px-3 py-1 text-xs font-medium text-white hover:bg-[#0B2E39]"
                      >
                        Reanudar
                      </button>
                    )}
                    {item.status === "uploaded" && (
                      <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                        Video recibido
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-3">
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#E3DFD6]">
                    <div
                      className={`h-full transition-all ${
                        item.status === "uploaded"
                          ? "bg-emerald-600"
                          : "bg-[#0F3D4C]"
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="mt-1 flex justify-between text-xs text-[#526066]">
                    <span>
                      {formatBytes(item.bytesUploaded)} /{" "}
                      {formatBytes(item.fileSizeBytes)}
                    </span>
                    <span>{pct}%</span>
                  </div>
                </div>

                {item.errorMessage && (
                  <p className="mt-2 text-xs text-amber-800">
                    {item.errorMessage}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="rounded-2xl border border-[#DFDBD2] bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Paso 2b · GPS externo (GPX) y desfase de reloj
            </p>
            <h3 className="mt-1 text-base font-semibold text-[#162328]">
              Sincronización de recorrido
            </h3>
            <p className="mt-1 text-xs text-[#526066]">
              Para iPhone, cargá el archivo <code>.gpx</code> grabado en paralelo.
              Si no hay archivo externo, el worker intentará leer telemetría
              GPMF embebida o procesará a 1 fotograma/s sin mapa.
            </p>
            <p className="mt-2 text-xs text-[#162328]">
              <strong>Estado GPS actual:</strong>{" "}
              {externalGpsPath
                ? `${gpsSource.toUpperCase()} · ${externalGpsPath.split("/").pop()}`
                : "Sin archivo GPS externo"}
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div>
              <input
                id="gps-file-input"
                type="file"
                accept=".gpx,application/gpx+xml,text/xml"
                disabled={isSavingGps}
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  e.target.value = "";
                  void handleGpsFileSelected(f);
                }}
                className="sr-only"
              />
              <label
                htmlFor="gps-file-input"
                className="inline-block cursor-pointer rounded-lg border border-[#0F3D4C] bg-white px-3 py-2 text-xs font-medium text-[#0F3D4C] hover:bg-[#0F3D4C]/5"
              >
                {externalGpsPath ? "Reemplazar GPX" : "Subir GPX"}
              </label>
            </div>

            <div className="flex items-end gap-2">
              <div>
                <label
                  htmlFor="gps-offset-input"
                  className="block text-[11px] font-medium text-[#526066]"
                >
                  Desfase (s)
                </label>
                <input
                  id="gps-offset-input"
                  type="number"
                  step="0.5"
                  value={gpsOffsetInput}
                  onChange={(e) => setGpsOffsetInput(e.target.value)}
                  className="w-24 rounded-lg border border-[#C9C4B8] bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
              <button
                type="button"
                disabled={isSavingGps}
                onClick={() => void handleSaveGpsOffset()}
                className="rounded-lg border border-[#C9C4B8] bg-[#FAF9F6] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#EFECE4] disabled:opacity-50"
              >
                Guardar desfase
              </button>
            </div>
          </div>
        </div>

        {gpsNotice && (
          <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            {gpsNotice}
          </p>
        )}

        <div className="mt-4 border-t border-[#EAE6DC] pt-3">
          <button
            type="button"
            onClick={() => setShowQualitySettings((prev) => !prev)}
            className="text-xs font-medium text-[#0F3D4C] hover:underline"
          >
            {showQualitySettings
              ? "Ocultar umbrales de desenfoque y exposición"
              : "Configurar umbrales de desenfoque y exposición"}
          </button>

          {showQualitySettings && (
            <div className="mt-3 grid gap-3 sm:grid-cols-5">
              <div>
                <label
                  htmlFor="q-blur"
                  className="block text-[11px] font-medium text-[#526066]"
                >
                  Laplaciano mín.
                </label>
                <input
                  id="q-blur"
                  type="number"
                  step="1"
                  value={minBlurVariance}
                  onChange={(e) => setMinBlurVariance(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-2 py-1 text-xs"
                />
              </div>
              <div>
                <label
                  htmlFor="q-min-bri"
                  className="block text-[11px] font-medium text-[#526066]"
                >
                  Brillo mín. (0–255)
                </label>
                <input
                  id="q-min-bri"
                  type="number"
                  step="1"
                  value={minBrightnessMean}
                  onChange={(e) => setMinBrightnessMean(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-2 py-1 text-xs"
                />
              </div>
              <div>
                <label
                  htmlFor="q-max-bri"
                  className="block text-[11px] font-medium text-[#526066]"
                >
                  Brillo máx. (0–255)
                </label>
                <input
                  id="q-max-bri"
                  type="number"
                  step="1"
                  value={maxBrightnessMean}
                  onChange={(e) => setMaxBrightnessMean(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-2 py-1 text-xs"
                />
              </div>
              <div>
                <label
                  htmlFor="q-over"
                  className="block text-[11px] font-medium text-[#526066]"
                >
                  Sobreexp. máx. (0–1)
                </label>
                <input
                  id="q-over"
                  type="number"
                  step="0.05"
                  value={maxOverexposedRatio}
                  onChange={(e) => setMaxOverexposedRatio(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-2 py-1 text-xs"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  disabled={isSavingGps}
                  onClick={() => void handleSaveQualityConfig()}
                  className="w-full rounded-lg border border-[#C9C4B8] bg-[#FAF9F6] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#EFECE4] disabled:opacity-50"
                >
                  Guardar umbrales
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <ChainageReferenceStep
        orgId={orgId}
        surveyId={surveyId}
        surveyDirection={initialDirection}
        gpsOffsetSeconds={Number.parseFloat(gpsOffsetInput) || 0}
        gpxText={gpxText}
        videoUrl={localVideoObjectUrl ?? initialPrimaryVideoUrl}
        videoFilename={
          videos.find((v) => v.id === referenceVideoId)?.filename ?? null
        }
        videoRecordedAtMs={videoRecordedAtMs}
        primaryVideoId={referenceVideoId}
        existingCalibrations={calibrations}
        onSaved={async () => {
          await refreshProcessingState();
          router.refresh();
        }}
        onApplySuggestedOffset={(s) => setGpsOffsetInput(String(s))}
      />

      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#DFDBD2] bg-white p-6 shadow-sm">
        <div>
          <h3 className="text-base font-semibold text-[#162328]">
            Paso 3 · Iniciar procesamiento
          </h3>
          <p className="mt-1 text-xs text-[#526066]">
            Encola el relevamiento en PostgreSQL para que el worker (Hito 1.2)
            valide el archivo, calcule el SHA-256 inmutable y procese los
            fotogramas.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleStartProcessing()}
          disabled={!hasUploadedVideo || hasActiveUpload || isStartingProcessing}
          className="rounded-lg bg-[#0F3D4C] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#0B2E39] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isStartingProcessing ? "Encolando..." : "Iniciar procesamiento"}
        </button>
      </div>

      <ProcessingRunsPanel
        surveyId={surveyId}
        runs={runs}
        jobs={jobs}
        events={events}
        derivatives={derivatives}
        videos={videos.map((v) => ({
          id: v.id,
          chapterIndex: v.chapterIndex,
          filename: v.filename,
          sha256: v.sha256,
        }))}
        busyRunId={busyRunId}
        onCancelRun={handleCancelRun}
        onRetryRun={handleRetryRun}
        onReprocessVideo={handleReprocessVideo}
      />
    </div>
  );
}
