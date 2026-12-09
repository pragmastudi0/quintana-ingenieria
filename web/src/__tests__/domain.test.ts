import { describe, expect, it } from "vitest";
import {
  PILOT_WARNING_BANNER,
  PROCESSING_STATUS_LABELS,
  PRODUCT_LIMITATIONS_TEXT,
  SIMULATED_RESULT_BANNER,
  STAGE_1_ALLOWED_POSITION_CONFIDENCE,
  formatChainageLabel,
} from "@/lib/domain";

describe("domain rules for Etapa 1", () => {
  it("keeps mandatory pilot and simulation disclaimers", () => {
    expect(PILOT_WARNING_BANNER).toBe("Modelo en prueba – resultados no validados");
    expect(SIMULATED_RESULT_BANNER).toBe(
      "Resultado simulado – no es una detección real",
    );
    expect(PRODUCT_LIMITATIONS_TEXT).toContain("profundidad de baches");
    expect(PRODUCT_LIMITATIONS_TEXT).toContain("IRI");
    expect(PRODUCT_LIMITATIONS_TEXT).toContain("retrorreflexión");
  });

  it("never allows position confidence A in Etapa 1", () => {
    expect(STAGE_1_ALLOWED_POSITION_CONFIDENCE).not.toContain("A");
    expect(STAGE_1_ALLOWED_POSITION_CONFIDENCE).toEqual(["B", "C", "none"]);
  });

  it("formats estimated chainages explicitly", () => {
    expect(formatChainageLabel(146.42, true)).toBe("km 146,420 (estimada)");
    expect(formatChainageLabel(null, true)).toBe("Sin progresiva");
  });

  it("maps paso_no_implementado and error_no_recuperable in Spanish", () => {
    expect(PROCESSING_STATUS_LABELS.paso_no_implementado).toBe(
      "Paso no implementado todavía",
    );
    expect(PROCESSING_STATUS_LABELS.error_no_recuperable).toBe(
      "Error no recuperable",
    );
  });
});
