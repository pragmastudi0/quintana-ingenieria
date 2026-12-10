/**
 * Filas y rutas que escribe el cliente al subir originales (auditoría A-01 y B-03).
 *
 * - survey_videos: el cliente solo crea la fila y marca el fin de la subida. Lo que sale del
 *   análisis (sha256, duración, resolución, fecha de grabación, desfases) lo escribe el worker.
 * - GPX: cada subida va a su propia ruta, sin upsert, para no reemplazar en silencio la base
 *   GPS de corridas previas; el worker registra su SHA-256.
 */

export function newUploadUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function buildGpxStoragePath(orgId: string, surveyId: string, filename: string): string {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_") || "track.gpx";
  return `${orgId}/${surveyId}/gpx/${newUploadUuid()}-${safeName}`;
}

export const GPX_UPLOAD_OPTIONS = { upsert: false } as const;

export interface SurveyVideoInsertInput {
  id: string;
  orgId: string;
  surveyId: string;
  chapterIndex: number;
  recordingGroupId: string | null;
  storagePath: string;
  file: File;
  uploadedBy: string;
}

export function buildSurveyVideoInsert(input: SurveyVideoInsertInput) {
  return {
    id: input.id,
    org_id: input.orgId,
    survey_id: input.surveyId,
    chapter_index: input.chapterIndex,
    recording_group_id: input.recordingGroupId,
    storage_bucket: "survey-videos",
    storage_path: input.storagePath,
    original_filename: input.file.name,
    file_size_bytes: input.file.size,
    mime_type: input.file.type || "video/mp4",
    upload_status: "uploading" as const,
    uploaded_by: input.uploadedBy,
  };
}

export const SURVEY_VIDEO_UPLOADED_UPDATE = { upload_status: "uploaded" } as const;

/** Capturas de mojones: ruta única por guardado y sin upsert (no hay política UPDATE). */
export function buildMilestoneSnapshotPath(
  orgId: string,
  surveyId: string,
  slot: "A" | "B",
): string {
  return `${orgId}/${surveyId}/milestones/cal-${Date.now()}-${newUploadUuid().slice(0, 8)}-${slot}.jpg`;
}

export const MILESTONE_SNAPSHOT_UPLOAD_OPTIONS = {
  contentType: "image/jpeg",
  upsert: false,
} as const;
