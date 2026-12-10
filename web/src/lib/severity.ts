/**
 * Severidad visual: la asigna el ingeniero al validar (opcional). No se deriva de la confianza
 * de la detección. Los criterios por clase viven en config/severity-guide.json (editable).
 */
import guide from "@/config/severity-guide.json";

export type SeverityLevel = "baja" | "media" | "alta";

export const SEVERITY_LEVELS: Array<{ value: SeverityLevel; label: string }> = [
  { value: "baja", label: "Baja" },
  { value: "media", label: "Media" },
  { value: "alta", label: "Alta" },
];

export interface SeverityGuideClass {
  rdd: string;
  clase: string;
  nombre: string;
  niveles: Record<SeverityLevel, { criterio: string; fotos: string[] }>;
}

export const SEVERITY_GUIDE: SeverityGuideClass[] = (guide as { clases: SeverityGuideClass[] }).clases;

export function guideFor(classCode: string): SeverityGuideClass | null {
  return SEVERITY_GUIDE.find((c) => c.clase === classCode) ?? null;
}

export const PHOTO_SLOTS_PER_LEVEL = 3;
