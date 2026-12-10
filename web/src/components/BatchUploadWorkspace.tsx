"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { RouteOption } from "@/components/NewSurveyForm";
import {
  extractGpxTimeRange,
  pairVideosWithGpx,
  type BatchGpxMeta,
  type BatchVideoMeta,
  type PairMatchMethod,
} from "@/lib/batch-pairing";
import {
  parseGpxText,
  parseMmssSeconds,
  previewChainageCalibration,
  type ChainageDirection,
} from "@/lib/chainage";
import {
  DEFAULT_CAMERA_MODEL,
  DEFAULT_PAVEMENT_MODEL_NAME,
  DEFAULT_PAVEMENT_MODEL_VERSION,
} from "@/lib/domain";
import { createClient } from "@/lib/supabase/client";
import { getSupabaseEnv } from "@/lib/supabase/env";
import {
  buildVideoStoragePath,
  createResumableVideoUpload,
  getSupabaseTusEndpoint,
} from "@/lib/tus-upload";
import {
  formatBytes,
  formatDuration,
  readBrowserVideoMetadata,
  readMp4CreationTimeMs,
} from "@/lib/video-files";
import {
  buildGpxStoragePath,
  buildSurveyVideoInsert,
  GPX_UPLOAD_OPTIONS,
  SURVEY_VIDEO_UPLOADED_UPDATE,
} from "@/lib/upload-rows";

interface LoadedGpxFile extends BatchGpxMeta {
  file: File;
  text: string;
}

interface BatchPairRow {
  videoKey: string;
  file: File;
  meta: BatchVideoMeta;
  width: number | null;
  height: number | null;
  gpxKey: string | null;
  matchMethod: PairMatchMethod;
  direction: ChainageDirection;
  kmA: string;
  mmssA: string;
  aheadA: string;
  kmB: string;
  mmssB: string;
  aheadB: string;
  status: "pending" | "uploading" | "done" | "error";
  progressPct: number;
  statusLabel: string;
  createdSurveyId: string | null;
}

interface BatchUploadWorkspaceProps {
  orgId: string;
  orgName: string;
  routes: RouteOption[];
  /** Auditoría A-03: crear rutas (catálogo) es exclusivo del admin. */
  canCreateRoutes?: boolean;
}

const MATCH_BADGES: Record<PairMatchMethod, string> = {
  timestamp: "Por horario",
  filename_order: "Por orden de nombre",
  manual: "Manual",
  none: "Sin GPX",
};

function generateUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}

function parseOptionalNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(",", ".");
  if (!cleaned) return null;
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) ? val : null;
}

export function BatchUploadWorkspace({
  orgId,
  orgName,
  routes,
  canCreateRoutes = false,
}: BatchUploadWorkspaceProps) {
  const [routeMode, setRouteMode] = useState<"existing" | "new">(
    routes.length > 0 || !canCreateRoutes ? "existing" : "new",
  );
  const [selectedRouteId, setSelectedRouteId] = useState(routes[0]?.id ?? "");
  const [newRouteCode, setNewRouteCode] = useState("");
  const [newRouteName, setNewRouteName] = useState("");
  const [surveyDate, setSurveyDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [cameraModel, setCameraModel] = useState(DEFAULT_CAMERA_MODEL);

  const [sameDirectionForAll, setSameDirectionForAll] = useState(true);
  const [globalDirection, setGlobalDirection] =
    useState<ChainageDirection>("ascendente");

  const [gpxFiles, setGpxFiles] = useState<LoadedGpxFile[]>([]);
  const [rows, setRows] = useState<BatchPairRow[]>([]);
  const [isReadingFiles, setIsReadingFiles] = useState(false);
  const [isProcessingBatch, setIsProcessingBatch] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const gpxByKey = useMemo(
    () => new Map(gpxFiles.map((g) => [g.key, g])),
    [gpxFiles],
  );

  async function handleFilesPicked(files: File[]) {
    if (files.length === 0) return;
    setGlobalError(null);
    setIsReadingFiles(true);

    try {
      const nextGpx: LoadedGpxFile[] = [...gpxFiles];
      const newVideos: BatchPairRow[] = [];

      for (const file of files) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith(".gpx")) {
          const text = await file.text();
          const range = extractGpxTimeRange(text);
          nextGpx.push({
            key: `gpx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            filename: file.name,
            startMs: range.startMs,
            endMs: range.endMs,
            file,
            text,
          });
        } else if (lower.endsWith(".mp4") || lower.endsWith(".mov")) {
          const [meta, recordedAtMs] = await Promise.all([
            readBrowserVideoMetadata(file),
            readMp4CreationTimeMs(file),
          ]);
          const key = `vid-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          newVideos.push({
            videoKey: key,
            file,
            meta: {
              key,
              filename: file.name,
              durationSeconds: meta.durationSeconds,
              recordedAtMs,
            },
            width: meta.width,
            height: meta.height,
            gpxKey: null,
            matchMethod: "none",
            direction: globalDirection,
            kmA: "",
            mmssA: "",
            aheadA: "0",
            kmB: "",
            mmssB: "",
            aheadB: "0",
            status: "pending",
            progressPct: 0,
            statusLabel: "Listo para subir",
            createdSurveyId: null,
          });
        }
      }

      const combinedRows = [...rows, ...newVideos];
      const autoMatches = pairVideosWithGpx(
        combinedRows.map((r) => r.meta),
        nextGpx,
      );
      const matchMap = new Map(autoMatches.map((m) => [m.videoKey, m]));

      const updatedRows = combinedRows.map((row) => {
        if (row.matchMethod === "manual" && row.gpxKey) {
          return row;
        }
        const matched = matchMap.get(row.videoKey);
        return {
          ...row,
          gpxKey: matched?.gpxKey ?? null,
          matchMethod: matched?.matchMethod ?? "none",
        };
      });

      setGpxFiles(nextGpx);
      setRows(updatedRows);
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : "No se pudieron leer los archivos.",
      );
    } finally {
      setIsReadingFiles(false);
    }
  }

  function updateRow(videoKey: string, patch: Partial<BatchPairRow>) {
    setRows((prev) =>
      prev.map((row) => (row.videoKey === videoKey ? { ...row, ...patch } : row)),
    );
  }

  async function handleStartBatch() {
    setGlobalError(null);
    if (rows.length === 0) {
      setGlobalError("Agregá al menos un video para iniciar el lote.");
      return;
    }

    setIsProcessingBatch(true);
    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!user || !session?.access_token) {
        setGlobalError("Tu sesión expiró. Volvé a iniciar sesión.");
        return;
      }

      let routeId = selectedRouteId;
      if (routeMode === "new" && canCreateRoutes) {
        const cleanCode = newRouteCode.trim().toUpperCase();
        const cleanName = newRouteName.trim();
        if (!cleanCode || !cleanName) {
          setGlobalError("Completá el código y el nombre de la nueva ruta.");
          return;
        }
        const { data: createdRoute, error: routeErr } = await supabase
          .from("routes")
          .insert({ org_id: orgId, code: cleanCode, name: cleanName })
          .select("id")
          .single();
        if (routeErr || !createdRoute) {
          setGlobalError(routeErr?.message ?? "No se pudo crear la ruta.");
          return;
        }
        routeId = createdRoute.id;
      }

      if (!routeId) {
        setGlobalError("Seleccioná o creá una ruta antes de continuar.");
        return;
      }

      const { url: supabaseUrl } = getSupabaseEnv();
      const endpoint = getSupabaseTusEndpoint(supabaseUrl);

      for (const row of rows) {
        if (row.status === "done") continue;

        const effectiveDirection = sameDirectionForAll
          ? globalDirection
          : row.direction;
        const gpxItem = row.gpxKey ? gpxByKey.get(row.gpxKey) ?? null : null;

        try {
          updateRow(row.videoKey, {
            status: "uploading",
            statusLabel: "Creando relevamiento…",
            progressPct: 0,
          });

          const { data: survey, error: surveyErr } = await supabase
            .from("surveys")
            .insert({
              org_id: orgId,
              route_id: routeId,
              direction: effectiveDirection,
              survey_date: surveyDate,
              camera_model: cameraModel.trim() || DEFAULT_CAMERA_MODEL,
              gps_source: gpxItem ? "gpx" : "none",
              gps_time_offset_seconds: 0,
              created_by: user.id,
            })
            .select("id")
            .single();

          if (surveyErr || !survey) {
            throw new Error(surveyErr?.message ?? "Error creando relevamiento");
          }

          let externalGpsPath: string | null = null;
          if (gpxItem) {
            updateRow(row.videoKey, { statusLabel: "Subiendo GPX…" });
            externalGpsPath = buildGpxStoragePath(orgId, survey.id, gpxItem.filename);
            const { error: gpxUpErr } = await supabase.storage
              .from("survey-gps")
              .upload(externalGpsPath, gpxItem.file, GPX_UPLOAD_OPTIONS);
            if (gpxUpErr) {
              throw new Error(`Error subiendo GPX: ${gpxUpErr.message}`);
            }
            const { error: updSurveyErr } = await supabase
              .from("surveys")
              .update({
                external_gps_path: externalGpsPath,
                gps_source: "gpx",
              })
              .eq("id", survey.id);
            if (updSurveyErr) {
              throw new Error(updSurveyErr.message);
            }
          }

          const videoId = generateUuid();
          const storagePath = buildVideoStoragePath(
            orgId,
            survey.id,
            videoId,
            row.file.name,
          );
          const { error: vidErr } = await supabase.from("survey_videos").insert(
            buildSurveyVideoInsert({
              id: videoId,
              orgId,
              surveyId: survey.id,
              chapterIndex: 1,
              recordingGroupId: null,
              storagePath,
              file: row.file,
              uploadedBy: user.id,
            }),
          );
          if (vidErr) throw new Error(vidErr.message);

          updateRow(row.videoKey, { statusLabel: "Subiendo video…" });
          await new Promise<void>((resolve, reject) => {
            const handle = createResumableVideoUpload({
              file: row.file,
              filename: row.file.name,
              mimeType: row.file.type || "video/mp4",
              objectPath: storagePath,
              endpoint,
              accessToken: session.access_token,
              fingerprintKey: `batch:${survey.id}:${videoId}:${row.file.name}:${row.file.size}`,
              onProgress(bytesUploaded) {
                const pct =
                  row.file.size > 0
                    ? Math.min(100, Math.round((bytesUploaded / row.file.size) * 100))
                    : 0;
                updateRow(row.videoKey, { progressPct: pct });
              },
              onSuccess() {
                resolve();
              },
              onError(err) {
                reject(err);
              },
            });
            void handle.start();
          });

          const { error: markUploadedErr } = await supabase
            .from("survey_videos")
            .update(SURVEY_VIDEO_UPLOADED_UPDATE)
            .eq("id", videoId);
          if (markUploadedErr) throw new Error(markUploadedErr.message);

          const kmAVal = parseOptionalNumber(row.kmA);
          const secAVal = parseMmssSeconds(row.mmssA);
          if (kmAVal !== null && secAVal !== null) {
            updateRow(row.videoKey, {
              statusLabel: "Guardando mojones de referencia…",
            });
            const points = gpxItem ? parseGpxText(gpxItem.text) : [];
            const syncAssumedStart = row.meta.recordedAtMs === null;
            const originMs =
              row.meta.recordedAtMs ??
              (points.length > 0 ? points[0].timestampMs : null);
            const kmBVal = parseOptionalNumber(row.kmB);
            const secBVal = parseMmssSeconds(row.mmssB);

            const mA = {
              slot: "A" as const,
              km: kmAVal,
              method: "video_time" as const,
              videoTimeSeconds: secAVal,
              aheadOffsetMeters: parseOptionalNumber(row.aheadA) ?? 0,
              lat: null,
              lon: null,
            };
            const mB =
              kmBVal !== null && secBVal !== null
                ? {
                    slot: "B" as const,
                    km: kmBVal,
                    method: "video_time" as const,
                    videoTimeSeconds: secBVal,
                    aheadOffsetMeters: parseOptionalNumber(row.aheadB) ?? 0,
                    lat: null,
                    lon: null,
                  }
                : null;

            const preview = previewChainageCalibration({
              points,
              direction: effectiveDirection,
              milestoneA: mA,
              milestoneB: mB,
              videoOriginTimestampMs: originMs,
              gpsOffsetSeconds: 0,
              syncAssumedStart,
            });

            const milestonesPayload: Array<Record<string, unknown>> = [
              {
                slot: "A",
                km: mA.km,
                method: "video_time",
                video_time_seconds: mA.videoTimeSeconds,
                ahead_offset_meters: mA.aheadOffsetMeters,
                lat: preview.milestoneACoords?.lat ?? null,
                lon: preview.milestoneACoords?.lon ?? null,
                track_distance_m: preview.dAMeters,
              },
            ];
            if (mB) {
              milestonesPayload.push({
                slot: "B",
                km: mB.km,
                method: "video_time",
                video_time_seconds: mB.videoTimeSeconds,
                ahead_offset_meters: mB.aheadOffsetMeters,
                lat: preview.milestoneBCoords?.lat ?? null,
                lon: preview.milestoneBCoords?.lon ?? null,
                track_distance_m: preview.dBMeters,
              });
            }

            await supabase.rpc("save_survey_chainage_calibration", {
              p_survey_id: survey.id,
              p_direction: effectiveDirection,
              p_milestones: milestonesPayload,
              p_correction_factor: preview.correctionFactor,
              p_gps_time_offset_seconds: 0,
              p_suggested_offset_seconds: preview.suggestedOffsetSeconds,
              p_sync_assumed_start: syncAssumedStart,
              p_warnings: preview.warnings,
              p_video_id: videoId,
              p_enqueue_recalculate: false,
            });
          }

          updateRow(row.videoKey, { statusLabel: "Iniciando análisis…" });
          const { error: startErr } = await supabase.rpc(
            "start_survey_processing",
            {
              p_survey_id: survey.id,
              p_model_name: DEFAULT_PAVEMENT_MODEL_NAME,
              p_model_version: DEFAULT_PAVEMENT_MODEL_VERSION,
              p_pipeline_version: "1.0",
            },
          );
          if (startErr) throw new Error(startErr.message);

          updateRow(row.videoKey, {
            status: "done",
            progressPct: 100,
            statusLabel: "Análisis iniciado",
            createdSurveyId: survey.id,
          });
        } catch (err) {
          updateRow(row.videoKey, {
            status: "error",
            statusLabel:
              err instanceof Error ? err.message : "Error en este par",
          });
        }
      }
    } finally {
      setIsProcessingBatch(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-[var(--radius-lg)] border border-line bg-surface p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-primary">
              Carga en lote ({orgName})
            </p>
            <h1 className="mt-1 text-lg font-semibold text-ink">
              Múltiples videos y archivos GPX
            </h1>
          </div>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2 md:grid-cols-4">
          <div className="sm:col-span-2">
            <p className="text-xs font-semibold text-ink">Ruta</p>
            <div className="mt-1.5 flex gap-3 text-xs">
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  checked={routeMode === "existing"}
                  onChange={() => setRouteMode("existing")}
                  disabled={routes.length === 0}
                />
                Existente
              </label>
              {canCreateRoutes && (
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    checked={routeMode === "new"}
                    onChange={() => setRouteMode("new")}
                  />
                  Nueva ruta
                </label>
              )}
            </div>
            {routeMode === "existing" ? (
              <select
                value={selectedRouteId}
                onChange={(e) => setSelectedRouteId(e.target.value)}
                className="mt-2 w-full rounded-[var(--radius-md)] border border-line-strong bg-surface px-3 py-2 text-xs"
              >
                {routes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} · {r.name}
                  </option>
                ))}
              </select>
            ) : (
              <div className="mt-2 grid grid-cols-3 gap-2">
                <input
                  type="text"
                  placeholder="Código (RP34)"
                  value={newRouteCode}
                  onChange={(e) => setNewRouteCode(e.target.value)}
                  className="rounded-[var(--radius-md)] border border-line-strong px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  placeholder="Nombre de ruta"
                  value={newRouteName}
                  onChange={(e) => setNewRouteName(e.target.value)}
                  className="col-span-2 rounded-[var(--radius-md)] border border-line-strong px-2.5 py-1.5 text-xs"
                />
              </div>
            )}
          </div>

          <label className="block text-xs">
            <span className="font-semibold text-ink">Fecha</span>
            <input
              type="date"
              value={surveyDate}
              onChange={(e) => setSurveyDate(e.target.value)}
              className="mt-1.5 w-full rounded-[var(--radius-md)] border border-line-strong px-2.5 py-2 text-xs"
            />
          </label>

          <label className="block text-xs">
            <span className="font-semibold text-ink">Cámara</span>
            <input
              type="text"
              value={cameraModel}
              onChange={(e) => setCameraModel(e.target.value)}
              className="mt-1.5 w-full rounded-[var(--radius-md)] border border-line-strong px-2.5 py-2 text-xs"
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-4 rounded-[var(--radius-lg)] border border-line bg-surface-muted px-4 py-3 text-xs">
          <label className="flex items-center gap-2 font-medium text-ink">
            <input
              type="checkbox"
              checked={sameDirectionForAll}
              onChange={(e) => setSameDirectionForAll(e.target.checked)}
            />
            Usar el mismo sentido para todos
          </label>

          {sameDirectionForAll && (
            <select
              aria-label="Sentido común para todo el lote"
              value={globalDirection}
              onChange={(e) =>
                setGlobalDirection(e.target.value as ChainageDirection)
              }
              className="rounded-[var(--radius-md)] border border-line-strong bg-surface px-2.5 py-1 text-xs"
            >
              <option value="ascendente">Ascendente (+km)</option>
              <option value="descendente">Descendente (-km)</option>
            </select>
          )}
        </div>

        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void handleFilesPicked(Array.from(e.dataTransfer.files));
          }}
          className="mt-4 rounded-[var(--radius-lg)] border-2 border-dashed border-line-strong bg-surface-muted p-6 text-center"
        >
          <p className="text-sm font-medium text-ink">
            Seleccioná todos tus videos (.mp4 / .mov) y archivos .gpx juntos
          </p>
          <p className="mt-1 text-xs text-ink-muted">
            Se emparejan automáticamente por horario de grabación o por orden de
            nombre. Siempre podés corregir cada par abajo antes de confirmar.
          </p>
          <input
            id="batch-files-input"
            type="file"
            multiple
            accept="video/mp4,video/quicktime,.mp4,.mov,.gpx,application/gpx+xml"
            onChange={(e) => {
              const selected = Array.from(e.target.files ?? []);
              e.target.value = "";
              void handleFilesPicked(selected);
            }}
            className="sr-only"
          />
          <label
            htmlFor="batch-files-input"
            className="mt-3 inline-block cursor-pointer rounded-[var(--radius-md)] bg-primary px-4 py-2 text-xs font-medium text-white hover:bg-primary-strong"
          >
            {isReadingFiles
              ? "Leyendo metadatos..."
              : "Seleccionar videos y GPX"}
          </label>
        </div>

        {globalError && (
          <p role="alert" className="mt-4 rounded-[var(--radius-md)] bg-danger-soft p-3 text-xs text-danger">
            {globalError}
          </p>
        )}
      </section>

      {rows.length > 0 && (
        <section className="space-y-4 rounded-[var(--radius-lg)] border border-line bg-surface p-6 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-primary">
            Emparejamiento y mojones por par ({rows.length})
          </h2>

          <div className="space-y-4">
            {rows.map((row, idx) => {
              const effectiveDir = sameDirectionForAll
                ? globalDirection
                : row.direction;
              return (
                <div
                  key={row.videoKey}
                  className="space-y-3 rounded-[var(--radius-lg)] border border-line bg-surface-muted p-4 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-ink">
                        #{idx + 1} · {row.file.name}
                      </span>{" "}
                      <span className="text-ink-muted">
                        ({formatBytes(row.file.size)} ·{" "}
                        {formatDuration(row.meta.durationSeconds)})
                      </span>
                      <p className="text-[11px] text-ink-muted">
                        {row.meta.recordedAtMs !== null
                          ? `Hora grabada: ${new Date(row.meta.recordedAtMs).toISOString()}`
                          : "Sin hora de grabación embebida (emparejado por nombre o manual)"}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="rounded-full border border-line-strong bg-surface px-2.5 py-0.5 text-[11px] font-medium text-primary">
                        {MATCH_BADGES[row.matchMethod]}
                      </span>
                      {row.createdSurveyId && (
                        <Link
                          href={`/relevamientos/${row.createdSurveyId}`}
                          className="rounded-[var(--radius-md)] bg-primary px-2.5 py-1 text-[11px] font-medium text-white"
                        >
                          Ver relevamiento →
                        </Link>
                      )}
                    </div>
                  </div>

                  <div className="grid gap-3 md:grid-cols-2">
                    <label className="block">
                      <span className="font-medium text-ink">
                        GPX asignado
                      </span>
                      <select
                        aria-label={`GPX para ${row.file.name}`}
                        value={row.gpxKey ?? ""}
                        disabled={isProcessingBatch || row.status === "done"}
                        onChange={(e) =>
                          updateRow(row.videoKey, {
                            gpxKey: e.target.value || null,
                            matchMethod: e.target.value ? "manual" : "none",
                          })
                        }
                        className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong bg-surface px-2.5 py-1.5 text-xs"
                      >
                        <option value="">(Sin GPX — 1 fotograma/s)</option>
                        {gpxFiles.map((g) => (
                          <option key={g.key} value={g.key}>
                            {g.filename}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block">
                      <span className="font-medium text-ink">Sentido</span>
                      <select
                        value={effectiveDir}
                        disabled={
                          sameDirectionForAll ||
                          isProcessingBatch ||
                          row.status === "done"
                        }
                        onChange={(e) =>
                          updateRow(row.videoKey, {
                            direction: e.target.value as ChainageDirection,
                          })
                        }
                        className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong bg-surface px-2.5 py-1.5 text-xs disabled:opacity-60"
                      >
                        <option value="ascendente">Ascendente</option>
                        <option value="descendente">Descendente</option>
                      </select>
                    </label>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-[var(--radius-md)] border border-line bg-surface p-3">
                      <p className="font-semibold text-ink">
                        Mojón A (opcional)
                      </p>
                      <div className="mt-2 grid grid-cols-3 gap-2">
                        <input
                          type="text"
                          placeholder="Km (ej. 12)"
                          value={row.kmA}
                          disabled={isProcessingBatch || row.status === "done"}
                          onChange={(e) =>
                            updateRow(row.videoKey, { kmA: e.target.value })
                          }
                          className="rounded border border-line-strong px-2 py-1 text-xs"
                        />
                        <input
                          type="text"
                          placeholder="mm:ss"
                          value={row.mmssA}
                          disabled={isProcessingBatch || row.status === "done"}
                          onChange={(e) =>
                            updateRow(row.videoKey, { mmssA: e.target.value })
                          }
                          className="rounded border border-line-strong px-2 py-1 text-xs"
                        />
                        <input
                          type="number"
                          placeholder="Adel. (m)"
                          value={row.aheadA}
                          disabled={isProcessingBatch || row.status === "done"}
                          onChange={(e) =>
                            updateRow(row.videoKey, { aheadA: e.target.value })
                          }
                          className="rounded border border-line-strong px-2 py-1 text-xs"
                        />
                      </div>
                    </div>

                    <div className="rounded-[var(--radius-md)] border border-line bg-surface p-3">
                      <p className="font-semibold text-ink">
                        Mojón B (opcional — mejora precisión)
                      </p>
                      <div className="mt-2 grid grid-cols-3 gap-2">
                        <input
                          type="text"
                          placeholder="Km"
                          value={row.kmB}
                          disabled={isProcessingBatch || row.status === "done"}
                          onChange={(e) =>
                            updateRow(row.videoKey, { kmB: e.target.value })
                          }
                          className="rounded border border-line-strong px-2 py-1 text-xs"
                        />
                        <input
                          type="text"
                          placeholder="mm:ss"
                          value={row.mmssB}
                          disabled={isProcessingBatch || row.status === "done"}
                          onChange={(e) =>
                            updateRow(row.videoKey, { mmssB: e.target.value })
                          }
                          className="rounded border border-line-strong px-2 py-1 text-xs"
                        />
                        <input
                          type="number"
                          placeholder="Adel. (m)"
                          value={row.aheadB}
                          disabled={isProcessingBatch || row.status === "done"}
                          onChange={(e) =>
                            updateRow(row.videoKey, { aheadB: e.target.value })
                          }
                          className="rounded border border-line-strong px-2 py-1 text-xs"
                        />
                      </div>
                    </div>
                  </div>

                  {row.status !== "pending" && (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-ink-muted">
                        <span>{row.statusLabel}</span>
                        <span>{row.progressPct}%</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
                        <div
                          className={`h-full transition-all ${
                            row.status === "done"
                              ? "bg-ok"
                              : row.status === "error"
                                ? "bg-danger"
                                : "bg-primary"
                          }`}
                          style={{ width: `${row.progressPct}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="rounded-[var(--radius-lg)] border border-line bg-surface-muted p-4 text-xs">
            <p className="font-semibold text-ink">
              Resumen antes de procesar ({rows.length} relevamientos)
            </p>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-line text-ink-muted">
                    <th className="py-1.5 pr-3">#</th>
                    <th className="py-1.5 pr-3">Video</th>
                    <th className="py-1.5 pr-3">GPX</th>
                    <th className="py-1.5 pr-3">Sentido</th>
                    <th className="py-1.5">Mojones</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const gpxItem = r.gpxKey ? gpxByKey.get(r.gpxKey) : null;
                    const hasA = Boolean(r.kmA.trim() && r.mmssA.trim());
                    const hasB = Boolean(r.kmB.trim() && r.mmssB.trim());
                    return (
                      <tr key={r.videoKey} className="border-b border-line">
                        <td className="py-1.5 pr-3">{i + 1}</td>
                        <td className="py-1.5 pr-3 font-medium">{r.file.name}</td>
                        <td className="py-1.5 pr-3">
                          {gpxItem ? gpxItem.filename : "Sin GPX"}
                        </td>
                        <td className="py-1.5 pr-3 capitalize">
                          {sameDirectionForAll ? globalDirection : r.direction}
                        </td>
                        <td className="py-1.5">
                          {hasA && hasB
                            ? `A: km ${r.kmA} / B: km ${r.kmB} (Confianza B/C)`
                            : hasA
                              ? `A: km ${r.kmA} (Confianza C)`
                              : "Sin mojones (automático)"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                disabled={isProcessingBatch || isReadingFiles}
                onClick={() => void handleStartBatch()}
                className="rounded-[var(--radius-md)] bg-primary px-5 py-2.5 text-sm font-medium text-white hover:bg-primary-strong disabled:opacity-50"
              >
                {isProcessingBatch
                  ? "Subiendo e iniciando el análisis…"
                  : "Subir y procesar lote"}
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
