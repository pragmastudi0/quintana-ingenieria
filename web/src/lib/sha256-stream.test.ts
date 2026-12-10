// SHA-256 propio (B-09): vectores oficiales de NIST (FIPS 180-2, ejemplos de SHA-256) y tamaños
// en el borde del bloque de lectura de 8 MiB, comparados contra crypto.subtle.
import { webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DEFAULT_HASH_CHUNK_BYTES, Sha256, sha256File } from "@/lib/sha256-stream";

const enc = new TextEncoder();

async function subtleHex(bytes: Uint8Array): Promise<string> {
  return Buffer.from(await webcrypto.subtle.digest("SHA-256", bytes)).toString("hex");
}

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) {
    webcrypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  }
  return out;
}

const NIST_VECTORS: Array<[string, Uint8Array, string]> = [
  ["cadena vacía", new Uint8Array(0),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
  ["\"abc\"", enc.encode("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
  ["448 bits (abcdbcde…nopq)", enc.encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"],
  ["un millón de \"a\"", new Uint8Array(1_000_000).fill(0x61),
    "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"],
];

describe("SHA-256 propio — vectores NIST", () => {
  it.each(NIST_VECTORS)("%s: digestión directa", async (_name, data, expected) => {
    expect(new Sha256().update(data).digestHex()).toBe(expected);
    expect(await subtleHex(data)).toBe(expected);
  });

  it.each(NIST_VECTORS)("%s: archivo leído por bloques chicos", async (_name, data, expected) => {
    expect(await sha256File(new File([data as BlobPart], "v.bin"), { chunkSize: 4096 })).toBe(expected);
  });

  it("un millón de \"a\" en trozos irregulares da el mismo resultado", () => {
    const h = new Sha256();
    const data = new Uint8Array(1_000_000).fill(0x61);
    let pos = 0;
    for (const size of [1, 63, 64, 65, 55, 56, 127, 999_569]) {
      h.update(data.subarray(pos, pos + size));
      pos += size;
    }
    expect(pos).toBe(1_000_000);
    expect(h.digestHex()).toBe("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  });
});

describe("SHA-256 propio — borde del bloque de lectura de 8 MiB", () => {
  const MIB8 = 8 * 1024 * 1024;

  it("el bloque por defecto es de 8 MiB", () => {
    expect(DEFAULT_HASH_CHUNK_BYTES).toBe(MIB8);
  });

  it.each([
    ["0 bytes", 0],
    ["8 MiB − 1", MIB8 - 1],
    ["8 MiB", MIB8],
    ["8 MiB + 1", MIB8 + 1],
  ])("%s coincide con crypto.subtle", async (_name, size) => {
    const data = randomBytes(size);
    const chunks: number[] = [];
    const file = new File([data as BlobPart], "borde.bin");
    const hex = await sha256File(file, { onProgress: (p) => chunks.push(p) });
    expect(hex).toBe(await subtleHex(data));
    // Cantidad de lecturas: 0 o 1 hasta 8 MiB, 2 a partir de 8 MiB + 1.
    expect(chunks.length).toBe(size === 0 ? 1 : Math.ceil(size / MIB8));
    expect(chunks[chunks.length - 1]).toBe(1);
  }, 60_000);
});
