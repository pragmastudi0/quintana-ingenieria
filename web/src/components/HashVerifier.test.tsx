import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HashVerifier } from "./HashVerifier";

const rpcMock = vi.fn();

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    rpc: rpcMock,
  }),
}));

afterEach(() => {
  cleanup();
  rpcMock.mockReset();
});

describe("HashVerifier (privacidad pública de /verificar)", () => {
  it("muestra únicamente coincidencia, fecha y versión sin filtrar ubicaciones, organización ni contenido", async () => {
    const hash = "c".repeat(64);
    rpcMock.mockResolvedValue({
      data: {
        found: true,
        sha256: hash,
        entity_type: "informe_emitido",
        recorded_at: "2026-12-09T12:00:00Z",
        version_number: 2,
        // Campos sensibles hipotéticos que la UI debe ignorar siempre
        label: "Informe Confidencial Puente RP 34 km 12.345",
        org_name: "Organización Secreta SA",
        chainage_km: 12.345,
      },
      error: null,
    });

    const { container } = render(<HashVerifier />);

    const input = screen.getByPlaceholderText(/e3b0c44298/i);
    fireEvent.change(input, { target: { value: hash } });
    fireEvent.click(screen.getByRole("button", { name: /Verificar hash/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Evidencia verificada en el registro inmutable/i),
      ).toBeTruthy();
    });

    expect(rpcMock).toHaveBeenCalledWith("verify_evidence_hash", {
      p_sha256: hash,
    });
    expect(screen.getByText(/v2/)).toBeTruthy();
    expect(screen.getByText(/2026-12-09T12:00:00Z/)).toBeTruthy();

    const fullText = container.textContent ?? "";
    expect(fullText).not.toContain("Informe Confidencial");
    expect(fullText).not.toContain("RP 34");
    expect(fullText).not.toContain("12.345");
    expect(fullText).not.toContain("Organización Secreta SA");
    expect(fullText).not.toContain("Referencia:");
  });
});
