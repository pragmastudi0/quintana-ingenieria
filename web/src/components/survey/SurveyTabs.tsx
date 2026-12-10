"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Tabs } from "@/components/ui/Tabs";
import { REVIEW_COUNTS_EVENT, type ReviewCounts } from "@/lib/survey-summary";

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

const NavigateContext = createContext<(tab: string) => void>(() => {});

/** Cambiar de pestaña desde adentro de un panel (p. ej. «Revisar deterioros»). */
export function useSurveyTabNavigate() {
  return useContext(NavigateContext);
}

/**
 * Ficha de un relevamiento con pestañas. Los paneles quedan montados (ocultos) para
 * no perder lo que se estaba haciendo al cambiar de pestaña; la URL se actualiza con
 * ?tab= sin volver a cargar la página.
 */
export function SurveyTabs({
  surveyId,
  initialTab,
  pendingCount,
  panes,
}: {
  surveyId: string;
  initialTab: string | null;
  pendingCount: number;
  panes: Record<SurveyTab, ReactNode>;
}) {
  const [tab, setTab] = useState<SurveyTab>(parseSurveyTab(initialTab));
  const [pending, setPending] = useState(pendingCount);
  // Un panel se monta la primera vez que se abre (el mapa necesita estar visible para
  // tomar su tamaño) y después queda montado, oculto, para no perder lo hecho.
  const [visited, setVisited] = useState<Set<SurveyTab>>(() => new Set([parseSurveyTab(initialTab)]));

  useEffect(() => {
    const onCounts = (e: Event) => {
      const d = (e as CustomEvent<{ surveyId: string; counts: ReviewCounts }>).detail;
      if (d.surveyId === surveyId) setPending(d.counts.pending);
    };
    window.addEventListener(REVIEW_COUNTS_EVENT, onCounts);
    return () => window.removeEventListener(REVIEW_COUNTS_EVENT, onCounts);
  }, [surveyId]);

  function select(next: string) {
    const value = parseSurveyTab(next);
    setTab(value);
    setVisited((prev) => (prev.has(value) ? prev : new Set(prev).add(value)));
    window.history.replaceState(null, "", `/relevamientos/${surveyId}?tab=${value}`);
  }

  return (
    <NavigateContext.Provider value={select}>
      <div className="space-y-5">
        <Tabs
          label="Secciones del relevamiento"
          idPrefix="ficha"
          value={tab}
          onChange={select}
          items={SURVEY_TABS.map((t) => ({
            value: t.value,
            label: t.label,
            badge: t.value === "deterioros" ? pending : null,
          }))}
        />
        {SURVEY_TABS.map((t) => (
          <div
            key={t.value}
            role="tabpanel"
            id={`ficha-panel-${t.value}`}
            aria-labelledby={`ficha-${t.value}`}
            hidden={t.value !== tab}
            tabIndex={0}
          >
            {visited.has(t.value) ? panes[t.value] : null}
          </div>
        ))}
      </div>
    </NavigateContext.Provider>
  );
}
