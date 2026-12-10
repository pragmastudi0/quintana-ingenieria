// Auditoría 2026-12-10 — Tanda 4, parte web.
// B-05: pantalla de admin para aprobar licencias con motivo obligatorio.
// B-08: cabeceras de seguridad (CSP con frame-ancestors, nosniff, referrer).
// B-09: /verificar calcula el SHA-256 por bloques, sin cargar el archivo entero.
// B-10: organización activa elegida por el usuario, no la primera membresía.
import { webcrypto } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const rpcMock = vi.fn();
const refreshMock = vi.fn();

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ rpc: rpcMock }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock, push: vi.fn() }),
}));

import { HashVerifier } from "@/components/HashVerifier";
import { LicenseApprovalClient } from "@/components/LicenseApprovalClient";
import { getActiveOrg, pickActiveMembership } from "@/lib/active-org";
import { buildSecurityHeaders } from "@/lib/security-headers";
import { sha256File } from "@/lib/sha256-stream";
import nextConfig from "../../next.config";

afterEach(() => {
  cleanup();
  rpcMock.mockReset();
  refreshMock.mockReset();
});

async function subtleHex(bytes: Uint8Array): Promise<string> {
  const digest = await webcrypto.subtle.digest("SHA-256", bytes);
  return Buffer.from(digest).toString("hex");
}

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) {
    webcrypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  }
  return out;
}

// --------------------------------------------------------------------------- B-09
describe("B-09 — SHA-256 por bloques", () => {
  it("coincide con crypto.subtle en archivos que cruzan varios bloques", async () => {
    for (const size of [0, 1, 55, 56, 63, 64, 65, 1000, 3 * 4096 + 17]) {
      const data = randomBytes(size);
      const file = new File([data as BlobPart], "x.bin");
      expect(await sha256File(file, { chunkSize: 4096 })).toBe(await subtleHex(data));
    }
  });

  it("nunca lee el archivo entero de una vez y avisa el progreso", async () => {
    const data = randomBytes(10 * 1024 + 3);
    const file = new File([data as BlobPart], "grande.mp4");
    const whole = vi.fn();
    Object.defineProperty(file, "arrayBuffer", { value: whole });
    const progress: number[] = [];
    const hex = await sha256File(file, { chunkSize: 1024, onProgress: (p) => progress.push(p) });
    expect(hex).toBe(await subtleHex(data));
    expect(whole).not.toHaveBeenCalled();
    expect(progress.length).toBeGreaterThan(5);
    expect(progress[progress.length - 1]).toBe(1);
  });

  it("el verificador usa el hash por bloques", async () => {
    const data = randomBytes(5000);
    const file = new File([data as BlobPart], "evidencia.jpg");
    Object.defineProperty(file, "arrayBuffer", {
      value: vi.fn().mockRejectedValue(new Error("no cargar entero")),
    });
    rpcMock.mockResolvedValue({ data: { found: false }, error: null });

    const { container } = render(<HashVerifier />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });

    const expected = await subtleHex(data);
    await waitFor(() =>
      expect(rpcMock).toHaveBeenCalledWith("verify_evidence_hash", { p_sha256: expected }),
    );
  });
});

// --------------------------------------------------------------------------- B-08
describe("B-08 — cabeceras de seguridad", () => {
  function header(list: { key: string; value: string }[], key: string) {
    return list.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value ?? "";
  }

  it("arma CSP con frame-ancestors 'none' y Supabase permitido", () => {
    const list = buildSecurityHeaders({
      supabaseUrl: "https://abc.supabase.co",
      isDev: false,
    });
    const csp = header(list, "Content-Security-Policy");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toMatch(/connect-src [^;]*https:\/\/abc\.supabase\.co/);
    expect(csp).toMatch(/connect-src [^;]*wss:\/\/abc\.supabase\.co/);
    expect(csp).not.toContain("'unsafe-eval'");
    expect(header(list, "X-Frame-Options")).toBe("DENY");
    expect(header(list, "X-Content-Type-Options")).toBe("nosniff");
    expect(header(list, "Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  });

  it("next.config aplica las cabeceras a todas las rutas", async () => {
    const rules = await nextConfig.headers!();
    const all = rules.find((r) => r.source === "/:path*");
    expect(all).toBeDefined();
    expect(header(all!.headers, "Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });
});

// --------------------------------------------------------------------------- B-10
describe("B-10 — organización activa", () => {
  const memberships = [
    { org_id: "org-a", role: "viewer", org_name: "Consultora A" },
    { org_id: "org-b", role: "admin", org_name: "Consultora B" },
  ];

  it("usa la organización elegida por el usuario", () => {
    expect(pickActiveMembership(memberships, "org-b")?.role).toBe("admin");
  });

  it("si la elegida no es suya, usa la primera", () => {
    expect(pickActiveMembership(memberships, "org-ajena")?.org_id).toBe("org-a");
    expect(pickActiveMembership(memberships, null)?.org_id).toBe("org-a");
    expect(pickActiveMembership([], "org-b")).toBeNull();
  });

  it("getActiveOrg consulta las membresías del usuario y devuelve rol y nombre", async () => {
    const eq = vi.fn().mockResolvedValue({
      data: [
        { org_id: "org-a", role: "viewer", organizations: { name: "Consultora A" } },
        { org_id: "org-b", role: "admin", organizations: { name: "Consultora B" } },
      ],
    });
    const supabase = { from: () => ({ select: () => ({ eq }) }) };
    const active = await getActiveOrg(supabase, "user-1", "org-b");
    expect(eq).toHaveBeenCalledWith("user_id", "user-1");
    expect(active.active).toEqual({ org_id: "org-b", role: "admin", org_name: "Consultora B" });
    expect(active.memberships).toHaveLength(2);
  });
});

// --------------------------------------------------------------------------- B-05
describe("B-05 — aprobación de licencias", () => {
  const runs = [
    {
      id: "run-1",
      model_name: "rfdetr-small-rdd2022",
      model_version: "0.1.0-rdd2022",
      created_at: "2026-12-09T12:00:00Z",
      survey_label: "RP 34 · 2026-12-01",
    },
  ];

  it("no deja aprobar sin motivo", () => {
    render(<LicenseApprovalClient runs={runs} history={[]} />);
    const button = screen.getByRole("button", { name: /Aprobar licencia/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Motivo/i), { target: { value: "corto" } });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("aprueba con motivo llamando a la RPC con p_reason", async () => {
    rpcMock.mockResolvedValue({ data: { id: "run-1" }, error: null });
    render(<LicenseApprovalClient runs={runs} history={[]} />);
    fireEvent.change(screen.getByLabelText(/Motivo/i), {
      target: { value: "Dictamen legal 12/2026 favorable" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Aprobar licencia/i }));
    await waitFor(() =>
      expect(rpcMock).toHaveBeenCalledWith("set_run_license_status", {
        p_run_id: "run-1",
        p_license_status: "verified",
        p_reason: "Dictamen legal 12/2026 favorable",
      }),
    );
    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
  });

  it("muestra quién, cuándo y por qué en el historial", () => {
    render(
      <LicenseApprovalClient
        runs={[]}
        history={[
          {
            id: "ev-1",
            run_id: "run-9",
            created_at: "2026-12-10T10:00:00Z",
            actor_email: "admin@vial.local",
            reason: "Dictamen legal favorable",
            from_license: "internal_review",
            to_license: "verified",
          },
        ]}
      />,
    );
    expect(screen.getByText(/admin@vial\.local/)).toBeTruthy();
    expect(screen.getByText(/Dictamen legal favorable/)).toBeTruthy();
    expect(screen.getByText(/2026-12-10/)).toBeTruthy();
  });
});
