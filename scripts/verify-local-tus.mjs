import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(new URL("../web/package.json", import.meta.url));
const tus = require("tus-js-client");
const { createClient } = require("@supabase/supabase-js");

function getLocalSupabaseEnv() {
  const raw = execSync("supabase status -o env", { encoding: "utf8" });
  const vars = {};
  for (const line of raw.split("\n")) {
    const match = line.match(/^([A-Z0-9_]+)="?([^"]*)"?$/);
    if (match) {
      vars[match[1]] = match[2];
    }
  }
  return {
    apiUrl: vars.API_URL,
    anonKey: vars.ANON_KEY,
  };
}

class MemoryUrlStorage {
  constructor() {
    this.map = new Map();
  }
  async findAllUploads() {
    return Array.from(this.map.values());
  }
  async findUploadsByFingerprint(fp) {
    const v = this.map.get(fp);
    return v ? [v] : [];
  }
  async addUpload(fp, upload) {
    this.map.set(fp, upload);
    return fp;
  }
  async removeUpload(key) {
    this.map.delete(key);
  }
}

async function main() {
  const { apiUrl, anonKey } = getLocalSupabaseEnv();
  if (!apiUrl || !anonKey) {
    throw new Error("Supabase local no está corriendo (ejecutá `supabase start`).");
  }

  const supabase = createClient(apiUrl, anonKey);
  const { data: authData, error: authError } =
    await supabase.auth.signInWithPassword({
      email: "piloto@vial.local",
      password: "Piloto2026!",
    });

  if (authError || !authData.session || !authData.user) {
    throw new Error(`Falló login semilla: ${authError?.message}`);
  }

  const { data: orgs, error: orgError } = await supabase
    .from("organizations")
    .select("id")
    .limit(1);
  if (orgError || !orgs?.length) {
    throw new Error(`No se encontró organización: ${orgError?.message}`);
  }

  const orgId = orgs[0].id;
  const objectName = `${orgId}/verify-tus/${Date.now()}_sample.mp4`;
  const chunkSize = 6 * 1024 * 1024; // 6 MiB requerido por Supabase TUS
  const totalBytes = 14 * 1024 * 1024; // 14 MiB -> 3 fragmentos (6 + 6 + 2)
  const payload = Buffer.alloc(totalBytes);
  for (let i = 0; i < totalBytes; i += 4096) {
    payload[i] = (i / 4096) % 256;
  }
  const expectedSha = createHash("sha256").update(payload).digest("hex");

  const endpoint = `${apiUrl}/storage/v1/upload/resumable`;
  const urlStorage = new MemoryUrlStorage();
  const fingerprint = `verify:${objectName}:${totalBytes}`;
  let uploadUrl = null;
  let pausedOffset = 0;

  // 1. Subimos el primer fragmento (6 MiB) y cortamos la conexión
  await new Promise((resolve, reject) => {
    const upload = new tus.Upload(payload, {
      endpoint,
      chunkSize,
      retryDelays: [],
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      urlStorage,
      fingerprint: async () => fingerprint,
      headers: {
        authorization: `Bearer ${authData.session.access_token}`,
        "x-upsert": "false",
      },
      metadata: {
        bucketName: "survey-videos",
        objectName,
        contentType: "video/mp4",
        cacheControl: "3600",
      },
      onChunkComplete(_chunkBytes, bytesAccepted) {
        if (bytesAccepted > 0 && bytesAccepted < totalBytes && pausedOffset === 0) {
          pausedOffset = bytesAccepted;
          uploadUrl = upload.url;
          void upload.abort().then(resolve).catch(reject);
        }
      },
      onError: reject,
    });
    upload.start();
  });

  if (pausedOffset !== chunkSize) {
    throw new Error(`Offset inesperado al cortar: ${pausedOffset} !== ${chunkSize}`);
  }

  // Consultamos HEAD en Supabase Storage para confirmar el offset persistido en el servidor
  const headRes = await fetch(uploadUrl, {
    method: "HEAD",
    headers: {
      authorization: `Bearer ${authData.session.access_token}`,
      "Tus-Resumable": "1.0.0",
    },
  });
  const serverOffset = Number(headRes.headers.get("upload-offset") ?? "0");
  if (serverOffset !== chunkSize) {
    throw new Error(`HEAD devolvió Upload-Offset=${serverOffset}, esperado ${chunkSize}`);
  }

  // 2. Reanudamos desde el offset guardado hasta completar los 14 MiB
  let resumedFromOffset = null;
  await new Promise((resolve, reject) => {
    const resumed = new tus.Upload(payload, {
      endpoint,
      chunkSize,
      retryDelays: [],
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      urlStorage,
      fingerprint: async () => fingerprint,
      headers: {
        authorization: `Bearer ${authData.session.access_token}`,
        "x-upsert": "false",
      },
      metadata: {
        bucketName: "survey-videos",
        objectName,
        contentType: "video/mp4",
        cacheControl: "3600",
      },
      onProgress(bytesUploaded) {
        if (resumedFromOffset === null && bytesUploaded > pausedOffset) {
          resumedFromOffset = pausedOffset;
        }
      },
      onSuccess: resolve,
      onError: reject,
    });
    resumed.findPreviousUploads().then((prev) => {
      if (!prev.length) {
        reject(new Error("No se encontró subida previa para reanudar."));
        return;
      }
      resumed.resumeFromPreviousUpload(prev[0]);
      resumed.start();
    }, reject);
  });

  // 3. Descargamos desde Storage y comparamos SHA-256 byte a byte
  const { data: downloaded, error: dlError } = await supabase.storage
    .from("survey-videos")
    .download(objectName);
  if (dlError || !downloaded) {
    throw new Error(`Error al descargar archivo verificado: ${dlError?.message}`);
  }
  const actualBuf = Buffer.from(await downloaded.arrayBuffer());
  const actualSha = createHash("sha256").update(actualBuf).digest("hex");
  if (actualSha !== expectedSha) {
    throw new Error(`SHA-256 distinto: ${actualSha} !== ${expectedSha}`);
  }

  console.log(
    JSON.stringify({
      ok: true,
      totalBytes,
      pausedAtBytes: pausedOffset,
      serverHeadOffset: serverOffset,
      resumedFromBytes: resumedFromOffset,
      sha256: actualSha,
    }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
