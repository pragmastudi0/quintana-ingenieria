import * as tus from "tus-js-client";
import { sanitizeFilename } from "@/lib/video-files";

// Supabase Storage TUS requiere fragmentos de 6 MiB.
export const SUPABASE_TUS_CHUNK_SIZE = 6 * 1024 * 1024;
export const VIDEO_STORAGE_BUCKET = "survey-videos";

export function buildVideoStoragePath(
  orgId: string,
  surveyId: string,
  videoId: string,
  filename: string,
): string {
  return `${orgId}/${surveyId}/${videoId}/${sanitizeFilename(filename)}`;
}

export function getSupabaseTusEndpoint(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/upload/resumable`;
}

export interface ResumableUploadOptions {
  file: Blob | Buffer;
  filename: string;
  mimeType?: string;
  bucketName?: string;
  objectPath: string;
  endpoint: string;
  accessToken: string;
  fingerprintKey: string;
  chunkSize?: number;
  retryDelays?: number[];
  urlStorage?: tus.UrlStorage;
  onProgress?: (bytesUploaded: number, bytesTotal: number) => void;
  onChunkComplete?: (chunkSize: number, bytesAccepted: number, bytesTotal: number) => void;
  onSuccess?: () => void;
  onError?: (error: Error) => void;
}

export interface ResumableUploadHandle {
  start: () => Promise<void>;
  pause: () => Promise<void>;
  getUploadUrl: () => string | null;
}

export function createResumableVideoUpload(
  options: ResumableUploadOptions,
): ResumableUploadHandle {
  const {
    file,
    filename,
    mimeType = "video/mp4",
    bucketName = VIDEO_STORAGE_BUCKET,
    objectPath,
    endpoint,
    accessToken,
    fingerprintKey,
    chunkSize = SUPABASE_TUS_CHUNK_SIZE,
    retryDelays = [0, 2000, 5000, 10000, 20000],
    urlStorage,
    onProgress,
    onChunkComplete,
    onSuccess,
    onError,
  } = options;

  const upload = new tus.Upload(file, {
    endpoint,
    retryDelays,
    chunkSize,
    uploadDataDuringCreation: true,
    removeFingerprintOnSuccess: true,
    ...(urlStorage ? { urlStorage } : {}),
    fingerprint: async () => fingerprintKey,
    headers: {
      authorization: `Bearer ${accessToken}`,
      "x-upsert": "false",
    },
    metadata: {
      bucketName,
      objectName: objectPath,
      contentType: mimeType || "video/mp4",
      cacheControl: "3600",
      filename,
    },
    onProgress(bytesUploaded, bytesTotal) {
      onProgress?.(bytesUploaded, bytesTotal);
    },
    onChunkComplete(chunkBytes, bytesAccepted, bytesTotal) {
      onChunkComplete?.(chunkBytes, bytesAccepted, bytesTotal);
    },
    onSuccess() {
      onSuccess?.();
    },
    onError(err) {
      onError?.(err instanceof Error ? err : new Error(String(err)));
    },
  });

  return {
    async start() {
      if (urlStorage || tus.canStoreURLs) {
        try {
          const previousUploads = await upload.findPreviousUploads();
          if (previousUploads.length > 0) {
            upload.resumeFromPreviousUpload(previousUploads[0]);
          }
        } catch {
          // Si el navegador bloquea storage, iniciamos la subida igualmente.
        }
      }
      upload.start();
    },
    async pause() {
      await upload.abort();
    },
    getUploadUrl() {
      return upload.url;
    },
  };
}
