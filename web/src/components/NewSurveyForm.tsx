"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { DEFAULT_CAMERA_MODEL } from "@/lib/domain";
import {
  RouteStepFields,
  type RouteOption,
  type SurveyDirection,
} from "@/components/survey-wizard/RouteStepFields";
import { WizardNav, WizardSteps } from "@/components/survey-wizard/WizardSteps";

export type { RouteOption };

interface NewSurveyFormProps {
  orgId: string;
  orgName: string;
  routes: RouteOption[];
}

/** Paso 1 del asistente: crea el relevamiento y pasa a «Archivos». */
export function NewSurveyForm({ orgId, orgName, routes }: NewSurveyFormProps) {
  const router = useRouter();
  const [routeId, setRouteId] = useState(routes[0]?.id ?? "");
  const [direction, setDirection] = useState<SurveyDirection>("ascendente");
  const [surveyDate, setSurveyDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    if (!routeId) {
      setErrorMessage("Elegí la ruta del recorrido.");
      return;
    }
    setIsSubmitting(true);
    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        setErrorMessage("Tu sesión expiró. Volvé a iniciar sesión.");
        return;
      }

      // Lo demás toma valores por defecto; se ajusta en «Detalles técnicos» si hace falta.
      const { data: survey, error: surveyError } = await supabase
        .from("surveys")
        .insert({
          org_id: orgId,
          route_id: routeId,
          km_from: null,
          km_to: null,
          direction,
          survey_date: surveyDate,
          camera_model: DEFAULT_CAMERA_MODEL,
          gps_source: "gpx",
          gps_time_offset_seconds: 0,
          created_by: user.id,
        })
        .select("id")
        .single();

      if (surveyError || !survey) {
        setErrorMessage(surveyError?.message ?? "No se pudo crear el relevamiento.");
        return;
      }

      router.push(`/relevamientos/${survey.id}?paso=2`);
    } catch {
      setErrorMessage("Error inesperado al crear el relevamiento.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <WizardSteps current={1} />
      <form
        onSubmit={handleSubmit}
        data-testid="wizard-step"
        className="space-y-6 rounded-[var(--radius-lg)] border border-line bg-surface p-5 shadow-sm sm:p-6"
      >
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-primary">
            Paso 1 de 4 · Recorrido
          </p>
          <h2 className="mt-1 text-lg font-semibold text-ink">
            ¿Qué tramo recorriste?
          </h2>
          <p className="mt-1 text-xs text-ink-muted">{orgName}</p>
        </div>

        <RouteStepFields
          routes={routes}
          routeId={routeId}
          onRouteChange={setRouteId}
          direction={direction}
          onDirectionChange={setDirection}
          surveyDate={surveyDate}
          onDateChange={setSurveyDate}
        />

        {errorMessage && (
          <p role="alert" className="rounded-[var(--radius-md)] bg-danger-soft p-3 text-sm text-danger">
            {errorMessage}
          </p>
        )}

        <WizardNav
          nextType="submit"
          nextDisabled={!routeId}
          busy={isSubmitting}
          nextLabel={isSubmitting ? "Guardando…" : "Siguiente"}
        />
      </form>
      <p className="text-sm text-ink-muted">
        ¿Tenés varios videos y GPX de distintos recorridos?{" "}
        <Link href="/relevamientos/nuevo?lote=1" className="font-semibold text-primary hover:underline">
          Cargar varios a la vez
        </Link>
      </p>
    </div>
  );
}
