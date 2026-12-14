// La clave service_role solo la usa el route handler de informes, del lado del servidor.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

describe("SUPABASE_SERVICE_ROLE_KEY", () => {
  const files = sourceFiles(SRC).map((f) => ({ rel: relative(SRC, f), text: readFileSync(f, "utf8") }));

  it("solo lib/supabase/admin.ts lee la variable", () => {
    expect(files.filter((f) => f.text.includes("SUPABASE_SERVICE_ROLE_KEY")).map((f) => f.rel)).toEqual([
      "lib/supabase/admin.ts",
    ]);
  });

  it("solo el route handler de informes importa el cliente admin", () => {
    expect(files.filter((f) => f.text.includes("@/lib/supabase/admin")).map((f) => f.rel)).toEqual([
      "app/api/reports/[id]/pdf/route.ts",
    ]);
  });

  it("ningún componente de cliente importa el cliente admin ni la variable", () => {
    const client = files.filter((f) => /^["']use client["']/m.test(f.text));
    expect(client.length).toBeGreaterThan(0);
    for (const f of client) {
      expect(f.text).not.toContain("@/lib/supabase/admin");
      expect(f.text).not.toContain("SERVICE_ROLE");
    }
  });

  it("no existe una variante pública NEXT_PUBLIC_ de la clave", () => {
    expect(files.some((f) => /NEXT_PUBLIC_[A-Z_]*SERVICE/.test(f.text))).toBe(false);
  });
});
