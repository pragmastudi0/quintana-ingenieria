"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import {
  DEFAULT_CAMERA_MODEL,
  PILOT_WARNING_BANNER,
} from "@/lib/domain";

export interface RouteOption {
  id: string;
  code: string;
  name: string;
}

interface NewSurveyFormProps {
  orgId: string;
  orgName: string;
  routes: RouteOption[];
}

export function NewSurveyForm({ orgId, orgName, routes }: NewSurveyFormProps) {
  const router = useRouter();
  const [routeMode, setRouteMode] = useState<"existing" | "new">(
    routes.length > 0 ? "existing" : "new",
  );
  const [selectedRouteId, setSelectedRouteId] = useState(routes[0]?.id ?? "");
  const [newRouteCode, setNewRouteCode] = useState("");
  const [newRouteName, setNewRouteName] = useState("");
  const [kmFrom, setKmFrom] = useState("");
  const [kmTo, setKmTo] = useState("");
  const [direction, setDirection] = useState<"ascendente" | "descendente">(
    "ascendente",
  );
  const [surveyDate, setSurveyDate] = useState(
    () => new Date().toISOString().slice(0, 10),
  );
  const [cameraModel, setCameraModel] = useState(DEFAULT_CAMERA_MODEL);
  const [gpsSource, setGpsSource] = useState<"gpx" | "gpmf" | "nmea" | "none">(
    "gpx",
  );
  const [gpsOffsetSeconds, setGpsOffsetSeconds] = useState("0");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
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

      let routeId = selectedRouteId;
      if (routeMode === "new") {
        const cleanCode = newRouteCode.trim().toUpperCase();
        const cleanName = newRouteName.trim();
        if (!cleanCode || !cleanName) {
          setErrorMessage("Completá el código y el nombre de la nueva ruta.");
          return;
        }

        const { data: createdRoute, error: routeError } = await supabase
          .from("routes")
          .insert({
            org_id: orgId,
            code: cleanCode,
            name: cleanName,
          })
          .select("id")
          .single();

        if (routeError || !createdRoute) {
          setErrorMessage(
            routeError?.message ?? "No se pudo guardar la ruta nueva.",
          );
          return;
        }
        routeId = createdRoute.id;
      }

      if (!routeId) {
        setErrorMessage("Seleccioná o creá una ruta antes de continuar.");
        return;
      }

      const parsedKmFrom = kmFrom.trim() === "" ? null : Number(kmFrom);
      const parsedKmTo = kmTo.trim() === "" ? null : Number(kmTo);
      const parsedOffset =
        gpsOffsetSeconds.trim() === "" ? 0 : Number(gpsOffsetSeconds);

      if (
        (parsedKmFrom !== null && Number.isNaN(parsedKmFrom)) ||
        (parsedKmTo !== null && Number.isNaN(parsedKmTo)) ||
        Number.isNaN(parsedOffset)
      ) {
        setErrorMessage("Verificá los valores numéricos de progresiva y desfase.");
        return;
      }

      const { data: survey, error: surveyError } = await supabase
        .from("surveys")
        .insert({
          org_id: orgId,
          route_id: routeId,
          km_from: parsedKmFrom,
          km_to: parsedKmTo,
          direction,
          survey_date: surveyDate,
          camera_model: cameraModel.trim() || DEFAULT_CAMERA_MODEL,
          gps_source: gpsSource,
          gps_time_offset_seconds: parsedOffset,
          created_by: user.id,
        })
        .select("id")
        .single();

      if (surveyError || !survey) {
        setErrorMessage(
          surveyError?.message ?? "No se pudo crear el relevamiento.",
        );
        return;
      }

      router.push(`/relevamientos/${survey.id}`);
      router.refresh();
    } catch {
      setErrorMessage("Error inesperado al crear el relevamiento.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-6 rounded-2xl border border-[#DFDBD2] bg-white p-6 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EAE6DC] pb-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
            Paso 1 · Ruta, sentido y cámara ({orgName})
          </p>
          <h2 className="mt-1 text-lg font-semibold text-[#162328]">
            Nuevo relevamiento vial
          </h2>
        </div>
        <span className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-900">
          {PILOT_WARNING_BANNER}
        </span>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <label className="text-sm font-medium text-[#162328]">Ruta</label>
          {routes.length > 0 && (
            <div className="flex gap-2 text-xs">
              <button
                type="button"
                onClick={() => setRouteMode("existing")}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  routeMode === "existing"
                    ? "bg-[#0F3D4C] text-white"
                    : "bg-[#EFECE4] text-[#526066]"
                }`}
              >
                Existente
              </button>
              <button
                type="button"
                onClick={() => setRouteMode("new")}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  routeMode === "new"
                    ? "bg-[#0F3D4C] text-white"
                    : "bg-[#EFECE4] text-[#526066]"
                }`}
              >
                + Nueva ruta
              </button>
            </div>
          )}
        </div>

        {routeMode === "existing" && routes.length > 0 ? (
          <select
            value={selectedRouteId}
            onChange={(e) => setSelectedRouteId(e.target.value)}
            className="w-full rounded-lg border border-[#C9C4B8] bg-white px-3 py-2 text-sm text-[#162328] focus:border-[#0F3D4C] focus:outline-none"
          >
            {routes.map((route) => (
              <option key={route.id} value={route.id}>
                {route.code} · {route.name}
              </option>
            ))}
          </select>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="newRouteCode"
                className="block text-xs font-medium text-[#526066]"
              >
                Código de ruta
              </label>
              <input
                id="newRouteCode"
                type="text"
                required={routeMode === "new"}
                value={newRouteCode}
                onChange={(e) => setNewRouteCode(e.target.value)}
                placeholder="Ej. RP-5 / RN-9"
                className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm focus:border-[#0F3D4C] focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="newRouteName"
                className="block text-xs font-medium text-[#526066]"
              >
                Nombre / Tramo de referencia
              </label>
              <input
                id="newRouteName"
                type="text"
                required={routeMode === "new"}
                value={newRouteName}
                onChange={(e) => setNewRouteName(e.target.value)}
                placeholder="Ej. Autovía Córdoba – Alta Gracia"
                className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm focus:border-[#0F3D4C] focus:outline-none"
              />
            </div>
          </div>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="kmFrom"
            className="block text-sm font-medium text-[#162328]"
          >
            Progresiva desde (km · estimada)
          </label>
          <input
            id="kmFrom"
            type="number"
            step="0.001"
            value={kmFrom}
            onChange={(e) => setKmFrom(e.target.value)}
            placeholder="Ej. 140.000"
            className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm focus:border-[#0F3D4C] focus:outline-none"
          />
        </div>
        <div>
          <label
            htmlFor="kmTo"
            className="block text-sm font-medium text-[#162328]"
          >
            Progresiva hasta (km · estimada)
          </label>
          <input
            id="kmTo"
            type="number"
            step="0.001"
            value={kmTo}
            onChange={(e) => setKmTo(e.target.value)}
            placeholder="Ej. 150.000"
            className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm focus:border-[#0F3D4C] focus:outline-none"
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <span className="block text-sm font-medium text-[#162328]">
            Sentido de circulación
          </span>
          <div className="mt-1 grid grid-cols-2 gap-2">
            {(["ascendente", "descendente"] as const).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => setDirection(dir)}
                className={`rounded-lg border px-3 py-2 text-sm font-medium capitalize transition ${
                  direction === dir
                    ? "border-[#0F3D4C] bg-[#0F3D4C] text-white"
                    : "border-[#C9C4B8] bg-[#FAF9F6] text-[#39464B] hover:bg-[#F1EFE9]"
                }`}
              >
                {dir}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label
            htmlFor="surveyDate"
            className="block text-sm font-medium text-[#162328]"
          >
            Fecha del recorrido
          </label>
          <input
            id="surveyDate"
            type="date"
            required
            value={surveyDate}
            onChange={(e) => setSurveyDate(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm focus:border-[#0F3D4C] focus:outline-none"
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label
            htmlFor="cameraModel"
            className="block text-sm font-medium text-[#162328]"
          >
            Cámara utilizada
          </label>
          <input
            id="cameraModel"
            type="text"
            value={cameraModel}
            onChange={(e) => setCameraModel(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm focus:border-[#0F3D4C] focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="gpsSource"
            className="block text-sm font-medium text-[#162328]"
          >
            Fuente de GPS
          </label>
          <select
            id="gpsSource"
            value={gpsSource}
            onChange={(e) =>
              setGpsSource(e.target.value as "gpx" | "gpmf" | "nmea" | "none")
            }
            className="mt-1 w-full rounded-lg border border-[#C9C4B8] bg-white px-3 py-2 text-sm focus:border-[#0F3D4C] focus:outline-none"
          >
            <option value="gpx">GPX paralelo (iPhone / principal)</option>
            <option value="gpmf">Telemetría GPMF (GoPro)</option>
            <option value="nmea">Archivo NMEA</option>
            <option value="none">Sin GPS (muestreo 1 s)</option>
          </select>
        </div>
      </div>

      <div>
        <label
          htmlFor="gpsOffsetSeconds"
          className="block text-sm font-medium text-[#162328]"
        >
          Desfase manual video ↔ GPX (segundos)
        </label>
        <input
          id="gpsOffsetSeconds"
          type="number"
          step="0.5"
          value={gpsOffsetSeconds}
          onChange={(e) => setGpsOffsetSeconds(e.target.value)}
          className="mt-1 w-40 rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm focus:border-[#0F3D4C] focus:outline-none"
        />
        <p className="mt-1 text-xs text-[#526066]">
          La sincronización usa la hora de inicio del archivo de video contra el
          GPX. Este ajuste permite corregir diferencias de reloj en segundos.
        </p>
      </div>

      {errorMessage && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {errorMessage}
        </p>
      )}

      <div className="flex justify-end gap-3 border-t border-[#EAE6DC] pt-4">
        <button
          type="button"
          onClick={() => router.push("/relevamientos")}
          className="rounded-lg border border-[#C9C4B8] bg-white px-4 py-2 text-sm font-medium text-[#162328] hover:bg-[#F1EFE9]"
        >
          Cancelar
        </button>
        <button
          type="submit"
          disabled={isSubmitting}
          className="rounded-lg bg-[#0F3D4C] px-5 py-2 text-sm font-medium text-white transition hover:bg-[#0B2E39] disabled:opacity-60"
        >
          {isSubmitting ? "Guardando..." : "Crear y cargar videos"}
        </button>
      </div>
    </form>
  );
}
