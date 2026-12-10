/**
 * Cálculos de la pantalla de relevamiento para el operador (2026-12-10): progreso único, avisos
 * accionables en lenguaje simple y nombres de archivo legibles. Solo presentación: no cambia la
 * lógica de procesamiento.
 */
import type {
  ExistingRunRow,
  ProcessingJobRow,
} from "@/components/ProcessingRunsPanel";

/** Términos internos que no deben aparecer en la interfaz. */
export const INTERNAL_TERMS_PATTERN =
  /Hito \d|PostgreSQL|\bworker\b|\bTUS\b|Supabase|Vercel|encol/i;

const UUID_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i;

/** Nombre original del GPX: último tramo de la ruta, sin el UUID que se antepone al subirlo. */
export function displayGpxName(path: string | null | undefined): string | null {
  if (!path) return null;
  const last = path.split("/").pop() ?? path;
  return last.replace(UUID_PREFIX, "");
}

const PHONE_CODECS = new Set(["hevc", "h265", "hvc1", "h264", "avc1"]);

/**
 * El video no parece el original del teléfono: el nombre termina en «_km» (copia rotulada) o no
 * tiene hora de grabación y está recodificado (códec que un teléfono no graba).
 * `recordedAt` y `codec` llegan cuando el archivo ya se analizó; antes son `undefined`.
 */
export function looksLikeEditedVideo(video: {
  filename: string;
  recordedAt?: string | null;
  codec?: string | null;
}): boolean {
  if (/_km\.[a-z0-9]+$/i.test(video.filename)) return true;
  if (video.recordedAt === null && video.codec) {
    return !PHONE_CODECS.has(video.codec.toLowerCase());
  }
  return false;
}

export type OperatorStage =
  | "sin_procesar"
  | "subido"
  | "preparando"
  | "analizando"
  | "listo"
  | "error"
  | "cancelado";

export const OPERATOR_STAGE_STEPS: Array<{ stage: OperatorStage; label: string }> = [
  { stage: "subido", label: "Subido" },
  { stage: "preparando", label: "Preparando" },
  { stage: "analizando", label: "Analizando" },
  { stage: "listo", label: "Listo" },
];

export interface OperatorProgress {
  stage: OperatorStage;
  label: string;
  pct: number;
  etaSeconds: number | null;
  detections: number;
  /** Corridas vigentes: la última de cada video. */
  currentRuns: ExistingRunRow[];
}

const FINISHED = new Set(["revision_pendiente", "finalizado"]);
const ERRORS = new Set(["error_recuperable", "error_no_recuperable", "paso_no_implementado"]);
/** Trabajos que no son parte del análisis (se piden aparte o recalculan después). */
const SIDE_JOBS = new Set(["render_labeled_video", "recalculate_chainage"]);

/** La última corrida de cada video. */
export function currentRunsByVideo(runs: ExistingRunRow[]): ExistingRunRow[] {
  const latest = new Map<string, ExistingRunRow>();
  for (const r of runs) {
    const prev = latest.get(r.video_id);
    if (!prev || Date.parse(r.created_at) > Date.parse(prev.created_at)) {
      latest.set(r.video_id, r);
    }
  }
  return Array.from(latest.values());
}

function jobFraction(job: ProcessingJobRow): number {
  if (job.status === "completed") return 1;
  if (job.status === "running") return Math.min(1, Math.max(0, job.progress_pct / 100));
  return 0;
}

function runPct(run: ExistingRunRow, jobs: ProcessingJobRow[]): number {
  if (FINISHED.has(run.status)) return 100;
  const own = jobs.filter((j) => j.run_id === run.id && !SIDE_JOBS.has(j.job_type));
  const validate = own.filter((j) => j.job_type === "validate_video" || j.job_type === "process_video");
  const extract = own.filter((j) => j.job_type === "extract_frames");
  const detect = own.filter((j) => j.job_type === "detect_defects");
  const validateFrac =
    validate.length > 0
      ? Math.max(...validate.map(jobFraction))
      : extract.length > 0
        ? 1
        : 0;
  const extractFrac =
    extract.length > 0 ? extract.reduce((s, j) => s + jobFraction(j), 0) / extract.length : 0;
  const detectTotal = Math.max(detect.length, extract.length);
  const detectFrac =
    detectTotal > 0 ? detect.reduce((s, j) => s + jobFraction(j), 0) / detectTotal : 0;
  const pct = 5 * validateFrac + 40 * extractFrac + 55 * detectFrac;
  return run.status === "analisis_geoespacial" ? Math.max(pct, 95) : pct;
}

function runStage(run: ExistingRunRow, jobs: ProcessingJobRow[]): OperatorStage {
  if (FINISHED.has(run.status)) return "listo";
  if (ERRORS.has(run.status)) return "error";
  if (run.status === "cancelado") return "cancelado";
  if (run.status === "analisis_geoespacial") return "analizando";
  const own = jobs.filter((j) => j.run_id === run.id && !SIDE_JOBS.has(j.job_type));
  if (own.some((j) => j.job_type === "detect_defects")) return "analizando";
  if (own.some((j) => j.status !== "queued") || run.status === "archivo_validado") {
    return "preparando";
  }
  return "subido";
}

const STAGE_ORDER: OperatorStage[] = ["subido", "preparando", "analizando", "listo"];

export function operatorProgress(
  runs: ExistingRunRow[],
  jobs: ProcessingJobRow[],
  nowMs: number,
): OperatorProgress {
  const current = currentRunsByVideo(runs);
  if (current.length === 0) {
    return { stage: "sin_procesar", label: "", pct: 0, etaSeconds: null, detections: 0, currentRuns: [] };
  }
  const detections = current.reduce((s, r) => s + (r.detections_count ?? 0), 0);
  const stages = current.map((r) => runStage(r, jobs));
  if (stages.includes("error")) {
    return { stage: "error", label: "Con problemas", pct: 0, etaSeconds: null, detections, currentRuns: current };
  }
  if (stages.every((s) => s === "cancelado")) {
    return { stage: "cancelado", label: "Cancelado", pct: 0, etaSeconds: null, detections, currentRuns: current };
  }
  const active = stages.filter((s) => s !== "cancelado");
  // El estado general es el del video más atrasado.
  const stage = active.reduce(
    (min, s) => (STAGE_ORDER.indexOf(s) < STAGE_ORDER.indexOf(min) ? s : min),
    "listo" as OperatorStage,
  );
  const label = OPERATOR_STAGE_STEPS.find((s) => s.stage === stage)?.label ?? "";
  if (stage === "listo") {
    return { stage, label, pct: 100, etaSeconds: null, detections, currentRuns: current };
  }

  const activeRuns = current.filter((r) => r.status !== "cancelado");
  const avg = activeRuns.reduce((s, r) => s + runPct(r, jobs), 0) / activeRuns.length;
  const pct = Math.min(99, Math.floor(avg));

  const starts = activeRuns
    .map((r) => (r.started_at ? Date.parse(r.started_at) : NaN))
    .filter((t) => Number.isFinite(t));
  let etaSeconds: number | null = null;
  if (starts.length > 0 && pct >= 3) {
    const elapsed = (nowMs - Math.min(...starts)) / 1000;
    if (elapsed > 0) etaSeconds = Math.round((elapsed * (100 - pct)) / pct);
  }
  return { stage, label, pct, etaSeconds, detections, currentRuns: current };
}

export function formatEta(seconds: number | null): string | null {
  if (seconds === null) return null;
  if (seconds < 60) return "menos de 1 min restante";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `≈ ${minutes} min restantes`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `≈ ${h} h ${m} min restantes`;
}

export type NoticeAction =
  | "ajustar_desfase"
  | "usar_desfase_sugerido"
  | "reintentar"
  | "ver_resultados"
  | "ver_detalles";

export interface OperatorNotice {
  id: string;
  tone: "warning" | "error";
  text: string;
  action?: NoticeAction;
  runId?: string;
  suggestedOffsetSeconds?: number;
}

export interface NoticeVideo {
  id: string;
  filename: string;
  recordedAt?: string | null;
  codec?: string | null;
}

const ANALYZED = new Set([
  "archivo_validado",
  "procesando",
  "analisis_geoespacial",
  "revision_pendiente",
  "finalizado",
  "error_recuperable",
  "error_no_recuperable",
]);

function formatOffset(seconds: number): string {
  const abs = Math.abs(seconds);
  if (abs >= 3600 && abs % 3600 === 0) return `${seconds / 3600} h`;
  if (abs >= 60 && abs % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}

/** Solo avisos accionables, en lenguaje simple y con la acción sugerida. */
export function operatorNotices(params: {
  videos: NoticeVideo[];
  runs: ExistingRunRow[];
  hasGpx: boolean;
}): OperatorNotice[] {
  const { videos, runs, hasGpx } = params;
  const current = currentRunsByVideo(runs);
  const notices: OperatorNotice[] = [];

  for (const v of videos) {
    if (looksLikeEditedVideo(v)) {
      notices.push({
        id: `video_editado:${v.id}`,
        tone: "warning",
        text: `«${v.filename}» parece editado o convertido (no es el original del teléfono). Para ubicar bien cada deterioro, subí el original del teléfono, sin procesar.`,
      });
    }
  }

  const withoutClock = videos.some(
    (v) =>
      v.recordedAt === null &&
      current.some((r) => r.video_id === v.id && ANALYZED.has(r.status)),
  );
  if (withoutClock) {
    notices.push({
      id: "sin_hora",
      tone: "warning",
      text: "Este video no tiene la hora de grabación. Revisá en el mapa que los puntos coincidan; si están corridos, ajustá el desfase.",
      action: "ajustar_desfase",
    });
  }

  if (!hasGpx && videos.length > 0) {
    notices.push({
      id: "sin_gpx",
      tone: "warning",
      text: "Falta el GPX del recorrido: sin él no hay mapa ni progresivas. Si lo grabaste, agregalo en «Archivos».",
    });
  }

  const noOverlap = current.find((r) => r.quality_summary?.gps_sync_status === "no_overlap");
  if (noOverlap) {
    const suggested = noOverlap.quality_summary?.suggested_offset_seconds;
    notices.push({
      id: "gpx_no_overlap",
      tone: "error",
      text:
        typeof suggested === "number"
          ? `El GPX no coincide con la hora del video. Probá con el desfase sugerido (${formatOffset(suggested)}) y volvé a procesar.`
          : "El GPX no coincide con la hora del video. Revisá que sea el GPX de este recorrido.",
      action: typeof suggested === "number" ? "usar_desfase_sugerido" : undefined,
      suggestedOffsetSeconds: typeof suggested === "number" ? suggested : undefined,
    });
  } else if (current.some((r) => r.quality_summary?.gps_warning)) {
    notices.push({
      id: "gps_cortes",
      tone: "warning",
      text: "El GPS tuvo cortes: parte del recorrido puede quedar sin ubicación. Revisá el mapa de resultados.",
      action: "ver_resultados",
    });
  }

  for (const r of current) {
    if (r.status === "error_recuperable") {
      notices.push({
        id: `error:${r.id}`,
        tone: "error",
        text: "El análisis se interrumpió. Tocá «Reintentar» para seguir desde donde quedó.",
        action: "reintentar",
        runId: r.id,
      });
    } else if (r.status === "error_no_recuperable" || r.status === "paso_no_implementado") {
      notices.push({
        id: `error:${r.id}`,
        tone: "error",
        text: "No se pudo analizar este video. El motivo está en «Detalles técnicos»; si no sabés cómo seguir, avisá al administrador.",
        action: "ver_detalles",
        runId: r.id,
      });
    }
  }

  return notices;
}

/** Siguiente versión de procesamiento libre para reprocesar con el mismo modelo. */
export function nextPipelineVersion(runs: ExistingRunRow[], videoId: string): string {
  const used = runs
    .filter((r) => r.video_id === videoId)
    .map((r) => {
      const m = /^1\.(\d+)$/.exec(r.pipeline_version);
      return m ? Number(m[1]) : 0;
    });
  const next = (used.length > 0 ? Math.max(...used) : 0) + 1;
  return `1.${next}`;
}

/** Duración tipo reloj: «4:16», «1:02:05»; «—» si todavía no se conoce. */
export function formatClock(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return "—";
  }
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
