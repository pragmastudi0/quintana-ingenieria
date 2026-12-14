// Rediseño UX, parte 1: «Acerca de» reúne los límites técnicos y las licencias.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import AcercaPage from "@/app/(app)/acerca/page";
import { PRODUCT_LIMITATIONS_TEXT } from "@/lib/domain";

afterEach(() => cleanup());

describe("Acerca de", () => {
  it("dice qué no mide la plataforma y lista las licencias (Inter y IBM Plex Mono, OFL)", () => {
    render(<AcercaPage />);
    expect(screen.getByText(PRODUCT_LIMITATIONS_TEXT)).toBeInTheDocument();
    const lic = screen.getByRole("table", { name: "Licencias de terceros" });
    expect(lic.textContent).toMatch(/Inter.*SIL Open Font License 1\.1/s);
    expect(lic.textContent).toMatch(/IBM Plex Mono.*SIL Open Font License 1\.1/s);
    expect(lic.textContent).toMatch(/FFmpeg/);
    expect(lic.textContent).toMatch(/MapLibre/);
  });
});
