export interface ModelRow {
  model_name: string;
  model_version: string;
  license_status: string;
  runs: number;
  last_used: string;
}

export const LICENSE_LABELS: Record<string, string> = {
  internal_review: "Licencia en revisión",
  verified: "Licencia aprobada",
  simulated: "Datos de prueba",
};

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Cordoba" });

/** Modelos de detección usados en la empresa, en solo lectura (§7.2). */
export function ModelsTable({ models }: { models: ModelRow[] }) {
  if (models.length === 0) {
    return <p className="text-sm text-ink-muted">Todavía no se procesó ningún recorrido.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-[var(--radius-lg)] border border-line bg-surface">
      <table aria-label="Modelos de detección" className="w-full text-left text-sm">
        <thead className="bg-surface-muted text-xs text-ink-muted uppercase">
          <tr>
            <th className="px-4 py-2 font-semibold">Modelo</th>
            <th className="px-4 py-2 font-semibold">Versión</th>
            <th className="px-4 py-2 font-semibold">Licencia</th>
            <th className="px-4 py-2 font-semibold">Procesamientos</th>
            <th className="px-4 py-2 font-semibold">Último uso</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {models.map((m) => (
            <tr key={`${m.model_name}-${m.model_version}-${m.license_status}`}>
              <td className="px-4 py-3 text-ink">{m.model_name}</td>
              <td className="num px-4 py-3 text-ink">{m.model_version}</td>
              <td className="px-4 py-3 text-ink">{LICENSE_LABELS[m.license_status] ?? m.license_status}</td>
              <td className="px-4 py-3 text-ink">{m.runs}</td>
              <td className="px-4 py-3 text-ink-muted">{fmtDate(m.last_used)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function summarizeModels(rows: Array<{ model_name: string; model_version: string; license_status: string; created_at: string }>): ModelRow[] {
  const map = new Map<string, ModelRow>();
  for (const r of rows) {
    const key = `${r.model_name}|${r.model_version}|${r.license_status}`;
    const cur = map.get(key);
    if (cur) {
      cur.runs += 1;
      if (r.created_at > cur.last_used) cur.last_used = r.created_at;
    } else {
      map.set(key, { model_name: r.model_name, model_version: r.model_version, license_status: r.license_status, runs: 1, last_used: r.created_at });
    }
  }
  return [...map.values()].sort((a, b) => b.last_used.localeCompare(a.last_used));
}
