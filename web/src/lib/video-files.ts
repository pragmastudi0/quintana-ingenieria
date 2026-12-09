export interface ParsedGoProChapter {
  chapterIndex: number;
  recordingGroupId: string;
}

export interface AssignedVideoFile {
  file: File;
  chapterIndex: number;
  recordingGroupId: string | null;
}

export interface LocalVideoMetadata {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
}

const GOPRO_PATTERN = /^(G[XH])(\d{2})(\d{4})\.(mp4|mov)$/i;

export function parseGoProFilename(filename: string): ParsedGoProChapter | null {
  const match = filename.trim().match(GOPRO_PATTERN);
  if (!match) return null;

  const prefix = match[1].toUpperCase();
  const chapterIndex = Number.parseInt(match[2], 10);
  const groupDigits = match[3];
  if (!Number.isFinite(chapterIndex) || chapterIndex < 1) return null;

  return {
    chapterIndex,
    recordingGroupId: `${prefix}_${groupDigits}`,
  };
}

export function sortAndAssignChapters(
  files: File[],
  startingChapterIndex = 1,
): AssignedVideoFile[] {
  const entries = files.map((file, originalOrder) => ({
    file,
    originalOrder,
    gopro: parseGoProFilename(file.name),
  }));

  entries.sort((a, b) => {
    if (a.gopro && b.gopro) {
      if (a.gopro.recordingGroupId === b.gopro.recordingGroupId) {
        return a.gopro.chapterIndex - b.gopro.chapterIndex;
      }
      return a.gopro.recordingGroupId.localeCompare(b.gopro.recordingGroupId);
    }
    if (a.gopro && !b.gopro) return -1;
    if (!a.gopro && b.gopro) return 1;
    return a.originalOrder - b.originalOrder;
  });

  let nextSequential = Math.max(1, startingChapterIndex);
  return entries.map((entry) => {
    const chapterIndex =
      entry.gopro && startingChapterIndex === 1
        ? entry.gopro.chapterIndex
        : nextSequential++;

    if (entry.gopro && startingChapterIndex === 1) {
      nextSequential = Math.max(nextSequential, chapterIndex + 1);
    }

    return {
      file: entry.file,
      chapterIndex,
      recordingGroupId: entry.gopro?.recordingGroupId ?? null,
    };
  });
}

export function sanitizeFilename(filename: string): string {
  const trimmed = filename.trim();
  const sanitized = trimmed.replace(/[^a-zA-Z0-9._-]+/g, "_");
  return sanitized.length > 0 ? sanitized : "video.mp4";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const decimals = unitIdx <= 1 ? 0 : 2;
  return `${value.toFixed(decimals).replace(".", ",")} ${units[unitIdx]}`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return "Duración pendiente";
  }
  const totalSeconds = Math.round(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;

  if (hours > 0) {
    return `${hours} h ${minutes} min ${secs} s`;
  }
  if (minutes > 0) {
    return `${minutes} min ${secs} s`;
  }
  return `${secs} s`;
}

export function readBrowserVideoMetadata(
  file: File,
  timeoutMs = 5000,
): Promise<LocalVideoMetadata> {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return Promise.resolve({ durationSeconds: null, width: null, height: null });
  }

  return new Promise((resolve) => {
    const video = document.createElement("video");
    const objectUrl = URL.createObjectURL(file);
    let settled = false;

    const finish = (meta: LocalVideoMetadata) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(objectUrl);
      resolve(meta);
    };

    const timer = setTimeout(() => {
      finish({ durationSeconds: null, width: null, height: null });
    }, timeoutMs);

    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration)
        ? Number(video.duration.toFixed(3))
        : null;
      const width = video.videoWidth > 0 ? video.videoWidth : null;
      const height = video.videoHeight > 0 ? video.videoHeight : null;
      finish({ durationSeconds: duration, width, height });
    };
    video.onerror = () => {
      finish({ durationSeconds: null, width: null, height: null });
    };
    video.src = objectUrl;
  });
}
