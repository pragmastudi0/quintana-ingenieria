"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { parseGpxText, type ChainageDirection } from "@/lib/chainage";
import { cellularWarning, useConnectionType } from "@/lib/connection";
import { formatDate, formatFileSize } from "@/lib/format";
import { buttonClass } from "@/components/ui/Button";
import {
  DEFAULT_PAVEMENT_MODEL_NAME,
  DEFAULT_PAVEMENT_MODEL_VERSION,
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
  labeledVideoDownloadName,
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
import {
  currentRunsByVideo,
  displayGpxName,
  formatClock,
  nextPipelineVersion,
  operatorNotices,
  operatorProgress,
  type OperatorNotice,
} from "@/lib/operator-ui";
import { MilestonesStep } from "@/components/survey-wizard/MilestonesStep";
import {
  NoticeList,
  OperatorProgressPanel,
} from "@/components/survey-wizard/OperatorProgressPanel";
import {
  RouteStepFields,
  type RouteOption,
  type SurveyDirection,
} from "@/components/survey-wizard/RouteStepFields";
import {
  WizardNav,
  WizardSteps,
  type WizardStep,
} from "@/components/survey-wizard/WizardSteps";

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
  /** Hora de grabación leída del archivo (la completa el análisis). */
  recorded_at?: string | null;
  codec?: string | null;
  /** Fecha de carga (pestaña Archivos). */
  created_at?: string | null;
}

/** Parte de la ficha que muestra esta instancia; «all» conserva la pantalla completa. */
export type UploadSection = "all" | "wizard" | "resumen" | "archivos" | "tecnico";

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
  /** undefined: todavía no analizado. */
  recordedAt?: string | null;
  codec?: string | null;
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
  /** Paso del asistente al abrir (?paso=N). Sin él: progreso si ya se procesó, si no «Archivos». */
  initialStep?: WizardStep;
  /** «Detalles técnicos» abierto por defecto solo para admin. */
  isAdmin?: boolean;
  routes?: RouteOption[];
  surveyInfo?: {
    routeId: string;
    routeLabel: string;
    direction: SurveyDirection;
    surveyDate: string;
  };
  /** Parte de la ficha a mostrar (por defecto, todo junto como antes). */
  section?: UploadSection;
  /** URL firmada de descarga de cada video original (pestaña Archivos). */
  videoDownloadUrls?: Record<string, string>;
  /** URL firmada de descarga del GPX y sus datos de archivo (pestaña Archivos). */
  gpxDownloadUrl?: string | null;
  gpxFileInfo?: { sizeBytes: number | null; createdAt: string | null } | null;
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
  initialStep,
  isAdmin = false,
  routes = [],
  surveyInfo,
  section = "all",
  videoDownloadUrls = {},
  gpxDownloadUrl = null,
  gpxFileInfo = null,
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
      recordedAt: v.recorded_at,
      codec: v.codec,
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

  // Asistente del operador (2026-12-10).
  const [view, setView] = useState<"wizard" | "status">(
    section === "wizard" || initialStep ? "wizard" : initialRuns.length > 0 ? "status" : "wizard",
  );
  const [step, setStep] = useState<WizardStep>(initialStep ?? 2);
  const [routeId, setRouteId] = useState(surveyInfo?.routeId ?? routes[0]?.id ?? "");
  const [direction, setDirection] = useState<SurveyDirection>(
    surveyInfo?.direction ?? initialDirection,
  );
  const [surveyDate, setSurveyDate] = useState(surveyInfo?.surveyDate ?? "");
  const [isSavingRoute, setIsSavingRoute] = useState(false);
  const [gpxDisplayName, setGpxDisplayName] = useState<string | null>(
    displayGpxName(initialExternalGpsPath),
  );
  const [detailsOpen, setDetailsOpen] = useState(isAdmin);
  const [labeledRequested, setLabeledRequested] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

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
        .select("id, sha256, duration_seconds, width, height, recorded_at, codec")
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
            .createSignedUrl(d.storage_path, 3600, { download: labeledVideoDownloadName(d.created_at) });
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
            recorded_at?: string | null;
            codec?: string | null;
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
            recordedAt: fresh.recorded_at,
            codec: fresh.codec,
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

  const waitingLabeled =
    labeledRequested &&
    !derivatives.some((d) => d.derivative_type === "labeled_1080p_h264");

  useEffect(() => {
    if (!isAnyRunActive(runs, jobs) && !waitingLabeled) return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
      void refreshProcessingState();
    }, 2000);
    return () => clearInterval(timer);
  }, [runs, jobs, waitingLabeled, refreshProcessingState]);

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

  async function handleFilesSelected(all: File[]) {
    if (all.length === 0) return;
    // Una sola zona para videos y GPX: el GPX se vincula al relevamiento y los videos se suben.
    const isGpx = (f: File) => /\.gpx$/i.test(f.name) || /gpx/i.test(f.type);
    const gpxFiles = all.filter(isGpx);
    const selected = all.filter((f) => !isGpx(f));
    if (gpxFiles.length > 0) {
      await handleGpsFileSelected(gpxFiles[0]);
      if (gpxFiles.length > 1) {
        setGlobalError(
          `Elegiste ${gpxFiles.length} archivos GPX; se usó «${gpxFiles[0].name}». Un recorrido lleva un solo GPX.`,
        );
      }
    }
    if (selected.length === 0) return;
    if (gpxFiles.length <= 1) setGlobalError(null);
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
        `Para seguir subiendo «${item.filename}» después de recargar la página, volvé a elegir el mismo archivo: la subida sigue desde donde quedó.`,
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
      setGpxDisplayName(file.name);
      setGpsSource(nextSource);
      try {
        const text = await file.text();
        setGpxText(text);
      } catch {
        // Ignore if file.text() unavailable in mocked browser
      }
      setGpsNotice(`GPX «${file.name}» vinculado al recorrido.`);
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : "Error inesperado al subir GPS.",
      );
    } finally {
      setIsSavingGps(false);
    }
  }

  async function handleSaveGpsOffset(value?: number): Promise<boolean> {
    setGlobalError(null);
    setGpsNotice(null);
    const parsedOffset = value ?? Number.parseFloat(gpsOffsetInput);
    if (!Number.isFinite(parsedOffset)) {
      setGlobalError("Ingresá un desfase válido en segundos (p. ej. 0, -2.5, 4).");
      return false;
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
        return false;
      }
      setGpsOffsetInput(String(parsedOffset));
      setGpsNotice(
        `Desfase actualizado a ${parsedOffset} s. Si ya procesaste el video, volvé a procesarlo para aplicar el ajuste.`,
      );
      return true;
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
      setGpsNotice("Umbrales de desenfoque y exposición guardados para los próximos procesamientos.");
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
      if (section === "wizard") {
        // Dentro de la ficha: volver a Resumen, donde se ve el avance.
        router.replace(`/relevamientos/${surveyId}?tab=resumen`);
        return;
      }
      setView("status");
      await refreshProcessingState();
    } catch {
      setGlobalError("Error inesperado al iniciar el procesamiento.");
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

  async function handleReprocessVideo(videoId: string) {
    setGlobalError(null);
    setBusyRunId(videoId);
    try {
      const supabase = createClient();
      // Siempre el modelo real que tiene cargado el análisis: otra versión de modelo la
      // rechaza (auditoría M-13). La corrida nueva se distingue por la versión de proceso.
      const { error } = await supabase.rpc("reprocess_survey_video", {
        p_video_id: videoId,
        p_model_name: DEFAULT_PAVEMENT_MODEL_NAME,
        p_model_version: DEFAULT_PAVEMENT_MODEL_VERSION,
        p_pipeline_version: nextPipelineVersion(runs, videoId),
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

  async function handleSaveRouteStep() {
    setGlobalError(null);
    if (!routeId) {
      setGlobalError("Elegí la ruta del recorrido.");
      return;
    }
    setIsSavingRoute(true);
    try {
      const supabase = createClient();
      const { error } = await supabase
        .from("surveys")
        .update({ route_id: routeId, direction, survey_date: surveyDate })
        .eq("id", surveyId);
      if (error) {
        setGlobalError(`No se pudieron guardar los datos del recorrido: ${error.message}`);
        return;
      }
      setStep(2);
      router.refresh();
    } finally {
      setIsSavingRoute(false);
    }
  }

  async function handleRequestLabeled() {
    setGlobalError(null);
    const finished = currentRunsByVideo(runs).filter(
      (r) =>
        (r.status === "revision_pendiente" || r.status === "finalizado") &&
        !derivatives.some(
          (d) => d.run_id === r.id && d.derivative_type === "labeled_1080p_h264",
        ),
    );
    if (finished.length === 0) return;
    setBusyRunId("labeled");
    try {
      const supabase = createClient();
      for (const r of finished) {
        const { error } = await supabase.rpc("request_labeled_video", { p_run_id: r.id });
        if (error) {
          setGlobalError(`No se pudo pedir el video rotulado: ${error.message}`);
          return;
        }
      }
      setLabeledRequested(true);
      await refreshProcessingState();
    } finally {
      setBusyRunId(null);
    }
  }

  async function handleCancelCurrent() {
    for (const r of currentRunsByVideo(runs)) {
      if (isAnyRunActive([r])) await handleCancelRun(r.id);
    }
  }

  function openDetails(focusId?: string) {
    setDetailsOpen(true);
    if (focusId) {
      setTimeout(() => {
        const el = document.getElementById(focusId);
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
        el?.focus();
      }, 50);
    }
  }

  async function handleNoticeAction(notice: OperatorNotice) {
    if (notice.action === "reintentar" && notice.runId) {
      await handleRetryRun(notice.runId);
    } else if (notice.action === "ajustar_desfase") {
      openDetails("gps-offset-input");
    } else if (notice.action === "ver_detalles") {
      openDetails();
    } else if (
      notice.action === "usar_desfase_sugerido" &&
      typeof notice.suggestedOffsetSeconds === "number"
    ) {
      const saved = await handleSaveGpsOffset(notice.suggestedOffsetSeconds);
      if (!saved) return;
      for (const r of currentRunsByVideo(runs)) {
        await handleReprocessVideo(r.video_id);
      }
    }
  }

  // Auditoría A-04: los mojones se anclan al video que se ve, no al primero de la lista.
  const referenceVideoId = localVideoObjectUrl ? localPreviewVideoId : initialPrimaryVideoId;

  const noticeVideos = videos.map((v) => ({
    id: v.id,
    filename: v.filename,
    recordedAt: v.recordedAt,
    codec: v.codec,
  }));
  const allNotices = operatorNotices({
    videos: noticeVideos,
    runs,
    hasGpx: Boolean(externalGpsPath),
  });
  const filesNotices = allNotices.filter(
    (n) =>
      n.id.startsWith("video_editado") || (n.id === "sin_gpx" && hasUploadedVideo),
  );
  const progress = operatorProgress(runs, jobs, nowMs);
  const connectionType = useConnectionType();
  const cellularNotices = videos
    .filter((v) => v.status !== "uploaded")
    .map((v) => cellularWarning(v.fileSizeBytes, connectionType))
    .filter((m): m is string => m !== null);

  const activeCalibration =
    calibrations.find((c) => c.is_active) ?? calibrations[0] ?? null;

  const gpxMatch = useMemo(() => {
    if (!gpxText || videoRecordedAtMs === null) return null;
    const pts = parseGpxText(gpxText);
    if (pts.length === 0) return null;
    const first = pts[0].timestampMs;
    const last = pts[pts.length - 1].timestampMs;
    const offsetMs = (Number.parseFloat(gpsOffsetInput) || 0) * 1000;
    const start = videoRecordedAtMs + offsetMs;
    return start >= first - 60_000 && start <= last;
  }, [gpxText, videoRecordedAtMs, gpsOffsetInput]);

  const routeLabel =
    routes.find((r) => r.id === routeId)
      ? `${routes.find((r) => r.id === routeId)?.code} · ${routes.find((r) => r.id === routeId)?.name}`
      : (surveyInfo?.routeLabel ?? "Ruta");
  const uploadedVideos = videos.filter((v) => v.status === "uploaded");
  const totalDuration = uploadedVideos.reduce(
    (s, v) => s + (v.durationSeconds ?? 0),
    0,
  );
  const milestonesSummary =
    activeCalibration && activeCalibration.milestones.length > 0
      ? `Mojones: ${activeCalibration.milestones
          .map((m) => `km ${String(m.km).replace(".", ",")}`)
          .join(" y ")}`
      : "Sin mojones: la ubicación sale solo del GPS";

  const tick = (
    <span
      aria-label="Listo"
      className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-ok text-sm font-bold text-white"
    >
      ✓
    </span>
  );

  const showMain = section === "all" || section === "wizard" || section === "resumen";
  const createdAtById = new Map(initialVideos.map((v) => [v.id, v.created_at ?? null]));
  const currentRunIds = new Set(progress.currentRuns.map((r) => r.id));
  const labeledFiles = derivatives.filter(
    (d) => currentRunIds.has(d.run_id) && d.derivative_type === "labeled_1080p_h264",
  );
  const labeledInProgress =
    labeledRequested ||
    jobs.some(
      (j) =>
        currentRunIds.has(j.run_id) &&
        j.job_type === "render_labeled_video" &&
        (j.status === "queued" || j.status === "running"),
    );
  const canGenerateLabeled = progress.currentRuns.some(
    (r) => r.status === "revision_pendiente" || r.status === "finalizado",
  );

  return (
    <div className="space-y-6">
      {section === "archivos" && (
        <section aria-labelledby="archivos-titulo" className="rounded-[var(--radius-lg)] border border-line bg-surface shadow-sm">
          <h2 id="archivos-titulo" className="px-5 pt-4 text-base font-semibold text-ink">
            Archivos del recorrido
          </h2>
          <ul aria-label="Archivos del relevamiento" className="divide-y divide-line">
            {videos.map((v) => (
              <FileRow
                key={v.id}
                kind="Video original"
                name={v.filename}
                size={v.fileSizeBytes}
                date={createdAtById.get(v.id) ?? null}
                href={v.status === "uploaded" ? (videoDownloadUrls[v.id] ?? null) : null}
                note={v.status === "uploaded" ? null : "Todavía no terminó de subirse"}
              />
            ))}
            {gpxDisplayName && (
              <FileRow
                kind="Recorrido GPS"
                name={gpxDisplayName}
                size={gpxFileInfo?.sizeBytes ?? null}
                date={gpxFileInfo?.createdAt ?? null}
                href={gpxDownloadUrl}
              />
            )}
            <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-ink-muted">Copia del video con la progresiva escrita en pantalla</p>
                <p className="font-semibold text-ink">Video con kilometraje</p>
                {labeledFiles[0] && (
                  <p className="num text-xs text-ink-muted">
                    {formatFileSize(labeledFiles[0].file_size_bytes)} · {formatDate(labeledFiles[0].created_at)}
                  </p>
                )}
              </div>
              {labeledFiles.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {labeledFiles.map((d, i) =>
                    d.signed_url ? (
                      <a
                        key={d.id}
                        href={d.signed_url}
                        download={`video-con-km-${i + 1}.mp4`}
                        aria-label={labeledFiles.length > 1 ? `Descargar Video con kilometraje ${i + 1}` : "Descargar Video con kilometraje"}
                        className={buttonClass("secondary")}
                      >
                        Descargar
                      </a>
                    ) : null,
                  )}
                </div>
              ) : labeledInProgress ? (
                <p role="status" className="text-sm text-ink-muted">Generándose. Puede tardar unos minutos.</p>
              ) : canGenerateLabeled ? (
                <button type="button" disabled={busyRunId !== null} onClick={() => void handleRequestLabeled()} className={buttonClass("secondary")}>
                  Generar
                </button>
              ) : (
                <p className="text-sm text-ink-muted">Disponible cuando termine el análisis.</p>
              )}
            </li>
          </ul>
          {globalError && (
            <p role="alert" className="m-5 rounded-[var(--radius-md)] bg-danger-soft p-3 text-sm text-danger">
              {globalError}
            </p>
          )}
        </section>
      )}

      {!showMain ? null : view === "status" ? (
        <OperatorProgressPanel
          surveyId={surveyId}
          progress={progress}
          notices={allNotices}
          jobs={jobs}
          derivatives={derivatives}
          labeledRequested={labeledRequested}
          busy={busyRunId !== null}
          onRequestLabeled={() => void handleRequestLabeled()}
          onNoticeAction={(n) => void handleNoticeAction(n)}
          onCancel={() => void handleCancelCurrent()}
          onEditSteps={() => {
            if (section === "resumen") {
              router.push(`/relevamientos/${surveyId}?paso=2`);
              return;
            }
            setStep(2);
            setView("wizard");
          }}
          showLabeled={section !== "resumen"}
          showResultsLink={section !== "resumen"}
        />
      ) : (
        <div className="space-y-4">
          <WizardSteps current={step} />
          <section
            data-testid="wizard-step"
            className="space-y-6 rounded-[var(--radius-lg)] border border-line bg-surface p-5 shadow-sm sm:p-6"
          >
            {step === 1 && (
              <>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                    Paso 1 de 4 · Recorrido
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-ink">
                    ¿Qué tramo recorriste?
                  </h2>
                </div>
                <RouteStepFields
                  routes={routes}
                  routeId={routeId}
                  onRouteChange={setRouteId}
                  direction={direction}
                  onDirectionChange={setDirection}
                  surveyDate={surveyDate}
                  onDateChange={setSurveyDate}
                />
                {globalError && (
                  <p role="alert" className="rounded-[var(--radius-md)] bg-danger-soft p-3 text-sm text-danger">
                    {globalError}
                  </p>
                )}
                <WizardNav
                  onNext={() => void handleSaveRouteStep()}
                  nextDisabled={!routeId}
                  busy={isSavingRoute}
                />
              </>
            )}

            {step === 2 && (
              <>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                    Paso 2 de 4 · Archivos
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-ink">
                    Video y GPX del recorrido
                  </h2>
                </div>

                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleFilesSelected(Array.from(e.dataTransfer.files));
                  }}
                  className="rounded-[var(--radius-lg)] border-2 border-dashed border-line-strong bg-surface-muted p-8 text-center"
                >
                  <p className="text-base font-medium text-ink">
                    Arrastrá acá el video y el GPX juntos
                  </p>
                  <p className="mt-1 text-sm text-ink-muted">
                    Subí el video original del teléfono, sin editar. Si se corta la conexión, la
                    subida sigue desde donde quedó.
                  </p>
                  <input
                    id="video-file-input"
                    ref={fileInputRef}
                    type="file"
                    accept="video/mp4,video/quicktime,.mp4,.mov,.gpx,application/gpx+xml"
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
                    className="mt-4 inline-block cursor-pointer rounded-[var(--radius-md)] bg-primary px-5 py-2.5 text-sm font-medium text-white hover:bg-primary-strong"
                  >
                    {isPreparingFiles ? "Preparando archivos…" : "Seleccionar videos y GPX"}
                  </label>
                </div>

                {globalError && (
                  <p role="alert" className="rounded-[var(--radius-md)] bg-danger-soft p-3 text-sm text-danger">
                    {globalError}
                  </p>
                )}

                {cellularNotices.length > 0 && (
                  <p role="status" className="rounded-[var(--radius-md)] border border-warn/30 bg-warn-soft p-3 text-sm text-warn">
                    {cellularNotices[0]}
                  </p>
                )}

                {(videos.length > 0 || gpxDisplayName) && (
                  <ul className="divide-y divide-line rounded-[var(--radius-lg)] border border-line">
                    {videos.map((item) => {
                      const pct =
                        item.fileSizeBytes > 0
                          ? Math.min(
                              100,
                              Math.round((item.bytesUploaded / item.fileSizeBytes) * 100),
                            )
                          : 0;
                      return (
                        <li key={item.id} className="space-y-2 px-4 py-3">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-3">
                              <span className="text-lg" aria-hidden="true">
                                🎥
                              </span>
                              <span className="font-medium text-ink">{item.filename}</span>
                              <span className="text-sm text-ink-muted">
                                {formatClock(item.durationSeconds)}
                              </span>
                            </div>
                            {item.status === "uploaded" ? (
                              tick
                            ) : item.status === "uploading" ? (
                              <div className="flex items-center gap-3">
                                <span className="text-sm text-ink-muted">Subiendo… {pct} %</span>
                                <button
                                  type="button"
                                  onClick={() => void handlePause(item.id)}
                                  className="rounded-[var(--radius-md)] border border-line-strong bg-surface px-3 py-1 text-xs font-medium text-ink hover:bg-surface-muted"
                                >
                                  Pausar
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void handleResume(item)}
                                className="rounded-[var(--radius-md)] bg-primary px-3 py-1 text-xs font-medium text-white hover:bg-primary-strong"
                              >
                                Reanudar
                              </button>
                            )}
                          </div>
                          {item.status === "uploading" && (
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
                              <div
                                className="h-full bg-primary transition-all"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          )}
                          {item.errorMessage && (
                            <p className="text-xs text-warn">{item.errorMessage}</p>
                          )}
                        </li>
                      );
                    })}
                    {gpxDisplayName && (
                      <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                        <div className="flex items-center gap-3">
                          <span className="text-lg" aria-hidden="true">
                            📍
                          </span>
                          <span className="font-medium text-ink">{gpxDisplayName}</span>
                          {gpxMatch === true && (
                            <span className="text-sm text-ok">
                              Coincide con la hora del video
                            </span>
                          )}
                          {gpxMatch === false && (
                            <span className="text-sm text-warn">
                              La hora no coincide con la del video: se puede ajustar después
                            </span>
                          )}
                        </div>
                        {isSavingGps ? (
                          <span className="text-sm text-ink-muted">Subiendo…</span>
                        ) : (
                          tick
                        )}
                      </li>
                    )}
                  </ul>
                )}

                <NoticeList notices={filesNotices} surveyId={surveyId} />

                <WizardNav
                  onBack={() => setStep(1)}
                  onNext={() => setStep(3)}
                  nextDisabled={!hasUploadedVideo || hasActiveUpload}
                />
              </>
            )}

            {step === 3 && (
              <MilestonesStep
                orgId={orgId}
                surveyId={surveyId}
                direction={direction}
                gpsOffsetSeconds={Number.parseFloat(gpsOffsetInput) || 0}
                gpxText={gpxText}
                videoUrl={localVideoObjectUrl ?? initialPrimaryVideoUrl}
                videoRecordedAtMs={videoRecordedAtMs}
                primaryVideoId={referenceVideoId}
                activeCalibration={activeCalibration}
                onBack={() => setStep(2)}
                onDone={async (saved) => {
                  if (saved) await refreshProcessingState();
                  setStep(4);
                }}
              />
            )}

            {step === 4 && (
              <>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                    Paso 4 de 4 · Procesar
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-ink">
                    Revisá y procesá
                  </h2>
                </div>
                <ul className="space-y-2 rounded-[var(--radius-lg)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink">
                  <li>
                    {routeLabel} · {direction} · {surveyDate || "sin fecha"}
                  </li>
                  <li>
                    {uploadedVideos.length === 1
                      ? `Video ${uploadedVideos[0].filename}`
                      : `${uploadedVideos.length} videos`}{" "}
                    ({formatClock(totalDuration)}) ·{" "}
                    {gpxDisplayName ? `GPX ${gpxDisplayName}` : "sin GPX"}
                  </li>
                  <li>{milestonesSummary}</li>
                </ul>
                {globalError && (
                  <p role="alert" className="rounded-[var(--radius-md)] bg-danger-soft p-3 text-sm text-danger">
                    {globalError}
                  </p>
                )}
                <WizardNav
                  onBack={() => setStep(3)}
                  onNext={() => void handleStartProcessing()}
                  nextLabel={isStartingProcessing ? "Iniciando…" : "Procesar"}
                  nextDisabled={!hasUploadedVideo || hasActiveUpload}
                  busy={isStartingProcessing}
                />
              </>
            )}
          </section>
          {runs.length > 0 && (
            <button
              type="button"
              onClick={() =>
                section === "wizard" ? router.push(`/relevamientos/${surveyId}?tab=resumen`) : setView("status")
              }
              className="text-sm font-medium text-primary hover:underline"
            >
              Ver el estado del análisis
            </button>
          )}
        </div>
      )}

      {showMain && view === "status" && globalError && (
        <p role="alert" className="rounded-[var(--radius-md)] bg-danger-soft p-3 text-sm text-danger">
          {globalError}
        </p>
      )}

      {(section === "all" || section === "tecnico") && (
      <details
        open={detailsOpen}
        onToggle={(e) => setDetailsOpen(e.currentTarget.open)}
        className="rounded-[var(--radius-lg)] border border-line bg-surface shadow-sm"
      >
        <summary className="cursor-pointer px-6 py-4 text-sm font-semibold text-ink-muted hover:text-ink">
          Detalles técnicos
        </summary>
        <div className="space-y-6 border-t border-line px-6 py-5">
          {videos.length > 0 && (
            <div className="space-y-1 text-xs text-ink-muted">
              <p className="font-semibold text-ink">Archivos de video</p>
              {videos.map((v) => (
                <p key={v.id}>
                  {/* lenguaje: técnico */}
                  {`Cap. ${v.chapterIndex} · ${v.filename} · SHA-256: ${v.sha256 ?? "pendiente de cálculo"}${
                    v.width && v.height ? ` · ${v.width}×${v.height}` : ""
                  }${v.codec ? ` · códec ${v.codec}` : ""}${
                    v.recordedAt === undefined
                      ? ""
                      : v.recordedAt
                        ? ` · grabado ${new Date(v.recordedAt).toISOString()}`
                        : " · sin hora de grabación"
                  }`}
                </p>
              ))}
            </div>
          )}

          <div className="space-y-3">
            <p className="text-xs font-semibold text-ink">GPS y sincronización</p>
            <p className="text-xs text-ink">
              {gpxDisplayName ? `GPX: ${gpxDisplayName}` : "Sin archivo GPX"} · Fuente de
              ubicación: {gpsSource === "gpx" ? "GPX externo" : gpsSource === "gpmf" ? "GPS embebido en el video" : "sin GPS"}
            </p>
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
                  className="inline-block cursor-pointer rounded-[var(--radius-md)] border border-primary bg-surface px-3 py-2 text-xs font-medium text-primary hover:bg-primary/5"
                >
                  {externalGpsPath ? "Reemplazar GPX" : "Subir GPX"}
                </label>
              </div>
              <div className="flex items-end gap-2">
                <div>
                  <label
                    htmlFor="gps-offset-input"
                    className="block text-[11px] font-medium text-ink-muted"
                  >
                    Desfase video ↔ GPX (s)
                  </label>
                  <input
                    id="gps-offset-input"
                    type="number"
                    step="0.5"
                    value={gpsOffsetInput}
                    onChange={(e) => setGpsOffsetInput(e.target.value)}
                    className="w-28 rounded-[var(--radius-md)] border border-line-strong bg-surface px-2.5 py-1.5 text-xs"
                  />
                </div>
                <button
                  type="button"
                  disabled={isSavingGps}
                  onClick={() => void handleSaveGpsOffset()}
                  className="rounded-[var(--radius-md)] border border-line-strong bg-surface-muted px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-muted disabled:opacity-50"
                >
                  Guardar desfase
                </button>
              </div>
            </div>
            {gpsNotice && (
              <p className="rounded-[var(--radius-md)] bg-ok-soft px-3 py-2 text-xs text-ok">
                {gpsNotice}
              </p>
            )}

            <div className="border-t border-line pt-3">
              <button
                type="button"
                onClick={() => setShowQualitySettings((prev) => !prev)}
                className="text-xs font-medium text-primary hover:underline"
              >
                {showQualitySettings
                  ? "Ocultar umbrales de desenfoque y exposición"
                  : "Configurar umbrales de desenfoque y exposición"}
              </button>
              {showQualitySettings && (
                <div className="mt-3 grid gap-3 sm:grid-cols-5">
                  {(
                    [
                      ["q-blur", "Laplaciano mín.", "1", minBlurVariance, setMinBlurVariance],
                      ["q-min-bri", "Brillo mín. (0–255)", "1", minBrightnessMean, setMinBrightnessMean],
                      ["q-max-bri", "Brillo máx. (0–255)", "1", maxBrightnessMean, setMaxBrightnessMean],
                      ["q-over", "Sobreexp. máx. (0–1)", "0.05", maxOverexposedRatio, setMaxOverexposedRatio],
                    ] as const
                  ).map(([id, label, stepAttr, value, setter]) => (
                    <div key={id}>
                      <label htmlFor={id} className="block text-[11px] font-medium text-ink-muted">
                        {label}
                      </label>
                      <input
                        id={id}
                        type="number"
                        step={stepAttr}
                        value={value}
                        onChange={(e) => setter(e.target.value)}
                        className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-2 py-1 text-xs"
                      />
                    </div>
                  ))}
                  <div className="flex items-end">
                    <button
                      type="button"
                      disabled={isSavingGps}
                      onClick={() => void handleSaveQualityConfig()}
                      className="w-full rounded-[var(--radius-md)] border border-line-strong bg-surface-muted px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-muted disabled:opacity-50"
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
            surveyDirection={direction}
            gpsOffsetSeconds={Number.parseFloat(gpsOffsetInput) || 0}
            gpxText={gpxText}
            videoUrl={localVideoObjectUrl ?? initialPrimaryVideoUrl}
            videoFilename={
              videos.find((v) => v.id === referenceVideoId)?.filename ?? null
            }
            videoRecordedAtMs={videoRecordedAtMs}
            primaryVideoId={referenceVideoId}
            existingCalibrations={calibrations}
            defaultOpen={isAdmin}
            onSaved={async () => {
              await refreshProcessingState();
            }}
            onApplySuggestedOffset={(s) => setGpsOffsetInput(String(s))}
          />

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
            onReprocessVideo={(videoId) => handleReprocessVideo(videoId)}
          />
        </div>
      </details>
      )}
    </div>
  );
}

function FileRow({
  kind,
  name,
  size,
  date,
  href,
  note = null,
}: {
  kind: string;
  name: string;
  size: number | null;
  date: string | null;
  href: string | null;
  note?: string | null;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
      <div className="min-w-0">
        <p className="text-xs font-medium text-ink-muted">{kind}</p>
        <p className="truncate font-semibold text-ink">{name}</p>
        <p className="num text-xs text-ink-muted">
          {formatFileSize(size)} · {formatDate(date)}
          {note ? ` · ${note}` : ""}
        </p>
      </div>
      {href && (
        <a href={href} download={name} aria-label={`Descargar ${name}`} className={buttonClass("secondary")}>
          Descargar
        </a>
      )}
    </li>
  );
}
