"use client";

import { useRouter } from "next/navigation";
import { ACTIVE_ORG_COOKIE, type ActiveMembership } from "@/lib/active-org";
import { ROLE_LABELS } from "@/lib/nav";

/** Selector de organización activa (auditoría B-10). */
export function OrgSwitcher({
  memberships,
  activeOrgId,
}: {
  memberships: ActiveMembership[];
  activeOrgId: string | null;
}) {
  const router = useRouter();
  if (memberships.length < 2) return null;
  return (
    <label className="flex flex-col gap-1 text-xs text-ink-muted">
      Empresa
      <select
        value={activeOrgId ?? ""}
        onChange={(e) => {
          document.cookie = `${ACTIVE_ORG_COOKIE}=${encodeURIComponent(e.target.value)}; path=/; max-age=31536000; samesite=lax`;
          router.refresh();
        }}
        className="min-h-11 rounded-[var(--radius-md)] border border-line-strong bg-surface px-2 text-sm text-ink"
      >
        {memberships.map((m) => (
          <option key={m.org_id} value={m.org_id}>
            {m.org_name || m.org_id} ({ROLE_LABELS[m.role] ?? m.role})
          </option>
        ))}
      </select>
    </label>
  );
}
