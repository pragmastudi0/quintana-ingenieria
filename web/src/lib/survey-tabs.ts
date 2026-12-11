/** Pestañas de la ficha de un relevamiento (común a servidor y cliente). */
export const SURVEY_TABS = [
  { value: "resumen", label: "Resumen" },
  { value: "video", label: "Video y mapa" },
  { value: "deterioros", label: "Deterioros" },
  { value: "archivos", label: "Archivos" },
  { value: "tecnico", label: "Detalles técnicos" },
] as const;

export type SurveyTab = (typeof SURVEY_TABS)[number]["value"];

export function parseSurveyTab(value: string | null | undefined): SurveyTab {
  return SURVEY_TABS.some((t) => t.value === value) ? (value as SurveyTab) : "resumen";
}
