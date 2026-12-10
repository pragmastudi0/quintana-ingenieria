export interface RouteOption {
  id: string;
  code: string;
  name: string;
}

export type SurveyDirection = "ascendente" | "descendente";

/** Paso 1 del asistente: ruta, sentido y fecha. Nada más. */
export function RouteStepFields({
  routes,
  routeId,
  onRouteChange,
  direction,
  onDirectionChange,
  surveyDate,
  onDateChange,
}: {
  routes: RouteOption[];
  routeId: string;
  onRouteChange: (id: string) => void;
  direction: SurveyDirection;
  onDirectionChange: (d: SurveyDirection) => void;
  surveyDate: string;
  onDateChange: (d: string) => void;
}) {
  return (
    <div className="space-y-5">
      <div>
        <label htmlFor="route-select" className="block text-sm font-medium text-ink">
          Ruta
        </label>
        {routes.length > 0 ? (
          <select
            id="route-select"
            value={routeId}
            onChange={(e) => onRouteChange(e.target.value)}
            className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong bg-surface px-3 py-2.5 text-sm text-ink focus:border-primary focus:outline-none"
          >
            {routes.map((route) => (
              <option key={route.id} value={route.id}>
                {route.code} · {route.name}
              </option>
            ))}
          </select>
        ) : (
          <p className="mt-1 rounded-[var(--radius-md)] bg-warn-soft px-3 py-2 text-sm text-warn">
            Todavía no hay rutas cargadas. Pedile al administrador que cargue la ruta.
          </p>
        )}
      </div>

      <div>
        <span className="block text-sm font-medium text-ink">Sentido</span>
        <div className="mt-1 grid grid-cols-2 gap-2">
          {(["ascendente", "descendente"] as const).map((dir) => (
            <button
              key={dir}
              type="button"
              aria-pressed={direction === dir}
              onClick={() => onDirectionChange(dir)}
              className={`rounded-[var(--radius-md)] border px-3 py-2.5 text-sm font-medium transition ${
                direction === dir
                  ? "border-primary bg-primary text-white"
                  : "border-line-strong bg-surface-muted text-ink hover:bg-surface-muted"
              }`}
            >
              {dir === "ascendente" ? "Ascendente (km crecientes)" : "Descendente (km decrecientes)"}
            </button>
          ))}
        </div>
      </div>

      <div>
        <label htmlFor="surveyDate" className="block text-sm font-medium text-ink">
          Fecha del recorrido
        </label>
        <input
          id="surveyDate"
          type="date"
          required
          value={surveyDate}
          onChange={(e) => onDateChange(e.target.value)}
          className="mt-1 w-full rounded-[var(--radius-md)] border border-line-strong px-3 py-2.5 text-sm focus:border-primary focus:outline-none sm:w-60"
        />
      </div>
    </div>
  );
}
