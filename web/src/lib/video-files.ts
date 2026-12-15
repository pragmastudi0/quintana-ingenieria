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
  recordedAtMs?: number | null;
}

const QUICKTIME_EPOCH_OFFSET_SEC = 2_082_844_800;

export async function readMp4CreationTimeMs(file: File): Promise<number | null> {
  if (typeof file.slice !== "function" || file.size < 32) return null;

  const chunkSize = Math.min(file.size, 256 * 1024);
  const ranges: Array<[number, number]> = [[0, chunkSize]];
  if (file.size > chunkSize) {
    ranges.push([Math.max(0, file.size - chunkSize), file.size]);
  }

  for (const [start, end] of ranges) {
    try {
      const buf = await file.slice(start, end).arrayBuffer();
      const bytes = new Uint8Array(buf);
      const latin1 = new TextDecoder("latin1").decode(bytes);

      const qtMatch = latin1.match(
        /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))/,
      );
      if (qtMatch) {
        const parsed = Date.parse(qtMatch[1]);
        if (Number.isFinite(parsed)) return parsed;
      }

      const mvhdIdx = latin1.indexOf("mvhd");
      if (mvhdIdx >= 4 && mvhdIdx + 24 < bytes.length) {
        const view = new DataView(buf);
        const version = bytes[mvhdIdx + 4];
        let creationSec: number | null = null;
        if (version === 0 && mvhdIdx + 12 <= bytes.length) {
          creationSec = view.getUint32(mvhdIdx + 8, false);
        } else if (version === 1 && mvhdIdx + 16 <= bytes.length) {
          const hi = view.getUint32(mvhdIdx + 8, false);
          const lo = view.getUint32(mvhdIdx + 12, false);
          creationSec = hi * 2 ** 32 + lo;
        }
        if (
          creationSec !== null &&
          creationSec > QUICKTIME_EPOCH_OFFSET_SEC + 946_684_800
        ) {
          return (creationSec - QUICKTIME_EPOCH_OFFSET_SEC) * 1000;
        }
      }
    } catch {
      // Ignore unreadable slices on synthetic test File objects
    }
  }
  return null;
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

/**
 * Nombre con el que se descarga el «Video con kilometraje». Se pasa a createSignedUrl como
 * `download` para que el Storage responda como adjunto: el atributo `download` de un enlace
 * no funciona con URLs de otro dominio y el navegador abría el video en la misma pestaña.
 */
export function labeledVideoDownloadName(createdAt?: string | null): string {
  const day = createdAt && /^\d{4}-\d{2}-\d{2}/.test(createdAt) ? `-${createdAt.slice(0, 10)}` : "";
  return `video-con-kilometraje${day}.mp4`;
}
