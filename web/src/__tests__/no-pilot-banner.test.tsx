import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LoginForm } from "@/components/LoginForm";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const SRC = join(__dirname, "..");
const BANNER = "Modelo en prueba";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      return name === "__tests__" ? [] : sourceFiles(full);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

describe("sin aviso «Modelo en prueba» (decisión del usuario 2026-12-10)", () => {
  it("el login no muestra el aviso", () => {
    render(<LoginForm supabaseConfigured={true} />);
    expect(screen.queryByText(/Modelo en prueba/)).not.toBeInTheDocument();
  });

  it("ningún archivo de la aplicación contiene el texto del aviso", () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      readFileSync(file, "utf8").includes(BANNER),
    );
    expect(offenders).toEqual([]);
  });

  it("ningún archivo usa la constante PILOT_WARNING_BANNER", () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      readFileSync(file, "utf8").includes("PILOT_WARNING_BANNER"),
    );
    expect(offenders).toEqual([]);
  });
});
