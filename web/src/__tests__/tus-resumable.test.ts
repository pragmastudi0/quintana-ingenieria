// @vitest-environment node
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { PreviousUpload, UrlStorage } from "tus-js-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createResumableVideoUpload } from "@/lib/tus-upload";

class MemoryUrlStorage implements UrlStorage {
  private entries = new Map<string, PreviousUpload>();

  async findAllUploads(): Promise<PreviousUpload[]> {
    return Array.from(this.entries.values());
  }

  async findUploadsByFingerprint(fingerprint: string): Promise<PreviousUpload[]> {
    const found = this.entries.get(fingerprint);
    return found ? [found] : [];
  }

  async addUpload(fingerprint: string, upload: PreviousUpload): Promise<string> {
    this.entries.set(fingerprint, upload);
    return fingerprint;
  }

  async removeUpload(urlStorageKey: string): Promise<void> {
    this.entries.delete(urlStorageKey);
  }
}

describe("TUS resumable upload mid-connection interruption", () => {
  const uploads = new Map<string, { length: number; chunks: Buffer[]; offset: number }>();
  const requestLog: Array<{ method: string; offset?: number; bytes?: number }> = [];
  let serverUrl = "";
  let server: ReturnType<typeof createServer>;
  let counter = 0;

  beforeAll(async () => {
    server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader(
        "Access-Control-Allow-Methods",
        "POST, PATCH, HEAD, OPTIONS",
      );
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, Upload-Length, Upload-Offset, Upload-Metadata, Tus-Resumable, x-upsert",
      );
      res.setHeader(
        "Access-Control-Expose-Headers",
        "Location, Upload-Offset, Upload-Length, Tus-Resumable",
      );
      res.setHeader("Tus-Resumable", "1.0.0");

      if (req.method === "OPTIONS") {
        res.statusCode = 204;
        res.end();
        return;
      }

      const bodyChunks: Buffer[] = [];
      for await (const chunk of req) {
        bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const body = Buffer.concat(bodyChunks);

      if (req.method === "POST" && req.url === "/files") {
        const id = `u${++counter}`;
        const length = Number(req.headers["upload-length"] ?? "0");
        uploads.set(id, {
          length,
          chunks: body.length > 0 ? [body] : [],
          offset: body.length,
        });
        requestLog.push({ method: "POST", offset: 0, bytes: body.length });
        res.statusCode = 201;
        res.setHeader("Location", `${serverUrl}/files/${id}`);
        res.setHeader("Upload-Offset", String(body.length));
        res.end();
        return;
      }

      const id = req.url?.replace("/files/", "") ?? "";
      const record = uploads.get(id);
      if (!record) {
        res.statusCode = 404;
        res.end();
        return;
      }

      if (req.method === "HEAD") {
        requestLog.push({ method: "HEAD", offset: record.offset });
        res.statusCode = 200;
        res.setHeader("Upload-Offset", String(record.offset));
        res.setHeader("Upload-Length", String(record.length));
        res.setHeader("Cache-Control", "no-store");
        res.end();
        return;
      }

      if (req.method === "PATCH") {
        const clientOffset = Number(req.headers["upload-offset"] ?? "-1");
        if (clientOffset !== record.offset) {
          res.statusCode = 409;
          res.end();
          return;
        }
        record.chunks.push(body);
        record.offset += body.length;
        requestLog.push({
          method: "PATCH",
          offset: clientOffset,
          bytes: body.length,
        });
        res.statusCode = 204;
        res.setHeader("Upload-Offset", String(record.offset));
        res.end();
        return;
      }

      res.statusCode = 405;
      res.end();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        serverUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it("cuts after first chunk and resumes from server offset without restarting", async () => {
    // 256 KiB payload with 64 KiB chunks -> 4 chunks total
    const payload = Buffer.alloc(256 * 1024);
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = i % 251;
    }
    const expectedHash = createHash("sha256").update(payload).digest("hex");
    const urlStorage = new MemoryUrlStorage();

    // 1. Primer intento: cortar conexión después del primer fragmento (64 KiB)
    let pausedAtBytes = 0;
    await new Promise<void>((resolve, reject) => {
      const handle = createResumableVideoUpload({
        file: payload,
        filename: "demo.mp4",
        objectPath: "org-1/survey-1/vid-1/demo.mp4",
        endpoint: `${serverUrl}/files`,
        accessToken: "test-token",
        fingerprintKey: "survey-1:demo.mp4:262144",
        chunkSize: 64 * 1024,
        retryDelays: [],
        urlStorage,
        onChunkComplete(_chunkBytes, bytesAccepted) {
          if (bytesAccepted > 0 && bytesAccepted < payload.length && pausedAtBytes === 0) {
            pausedAtBytes = bytesAccepted;
            void handle.pause().then(resolve).catch(reject);
          }
        },
        onError: reject,
      });
      void handle.start().catch(reject);
    });

    expect(pausedAtBytes).toBe(64 * 1024);
    expect(uploads.get("u1")?.offset).toBe(64 * 1024);

    // 2. Segundo intento: reanudar usando el mismo urlStorage
    await new Promise<void>((resolve, reject) => {
      const resumed = createResumableVideoUpload({
        file: payload,
        filename: "demo.mp4",
        objectPath: "org-1/survey-1/vid-1/demo.mp4",
        endpoint: `${serverUrl}/files`,
        accessToken: "test-token",
        fingerprintKey: "survey-1:demo.mp4:262144",
        chunkSize: 64 * 1024,
        retryDelays: [],
        urlStorage,
        onSuccess: resolve,
        onError: reject,
      });
      void resumed.start().catch(reject);
    });

    // Verificamos que solo existió 1 creación (POST), consultó HEAD y reanudó desde 65536
    const posts = requestLog.filter((r) => r.method === "POST");
    const heads = requestLog.filter((r) => r.method === "HEAD");
    const patches = requestLog.filter((r) => r.method === "PATCH");

    expect(posts).toHaveLength(1);
    expect(heads.length).toBeGreaterThanOrEqual(1);
    expect(heads[0].offset).toBe(64 * 1024);
    expect(patches[0].offset).toBe(64 * 1024);

    const totalTransferred = requestLog.reduce(
      (sum, entry) => sum + (entry.bytes ?? 0),
      0,
    );
    expect(totalTransferred).toBe(payload.length);

    const serverBuffer = Buffer.concat(uploads.get("u1")!.chunks);
    const serverHash = createHash("sha256").update(serverBuffer).digest("hex");
    expect(serverHash).toBe(expectedHash);
  });

  it("completes cleanly when urlStorage option is omitted", async () => {
    const payload = Buffer.from("hello-tus-default-storage");

    await new Promise<void>((resolve, reject) => {
      const upload = createResumableVideoUpload({
        file: payload,
        filename: "default-storage.mp4",
        objectPath: "org-1/survey-1/vid-2/default-storage.mp4",
        endpoint: `${serverUrl}/files`,
        accessToken: "test-token",
        fingerprintKey: "survey-1:default-storage.mp4:25",
        chunkSize: 64 * 1024,
        retryDelays: [],
        onSuccess: resolve,
        onError: reject,
      });
      void upload.start().catch(reject);
    });
  });
});
