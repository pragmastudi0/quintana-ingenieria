import { ROLE_LABELS } from "@/lib/nav";

export interface MemberRow {
  user_id: string;
  role: string;
  created_at: string;
}

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Cordoba" });

/** Usuarios de la empresa en solo lectura (§7.1). Invitar y cambiar roles es otra tarea. */
export function MembersTable({ members, currentUserId, currentEmail }: { members: MemberRow[]; currentUserId: string; currentEmail: string }) {
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-[var(--radius-lg)] border border-line bg-surface">
        <table aria-label="Usuarios de la empresa" className="w-full text-left text-sm">
          <thead className="bg-surface-muted text-xs text-ink-muted uppercase">
            <tr>
              <th className="px-4 py-2 font-semibold">Usuario</th>
              <th className="px-4 py-2 font-semibold">Rol</th>
              <th className="px-4 py-2 font-semibold">Desde</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {members.map((m) => (
              <tr key={m.user_id}>
                <td className="px-4 py-3 text-ink">
                  {m.user_id === currentUserId ? `${currentEmail} (vos)` : <span className="num text-ink-muted">Usuario {m.user_id.slice(0, 8)}</span>}
                </td>
                <td className="px-4 py-3 text-ink">{ROLE_LABELS[m.role] ?? m.role}</td>
                <td className="px-4 py-3 text-ink-muted">{fmtDate(m.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-sm text-ink-muted">
        Por ahora esta lista es de solo lectura. Invitar usuarios y cambiar roles se agrega antes del piloto.
      </p>
    </div>
  );
}
