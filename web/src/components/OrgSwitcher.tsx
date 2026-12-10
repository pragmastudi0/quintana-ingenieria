"use client";

import { useRouter } from "next/navigation";
import { ACTIVE_ORG_COOKIE, type ActiveMembership } from "@/lib/active-org";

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
    <label className="flex items-center gap-2 text-xs text-[#526066]">
      Organización
      <select
        value={activeOrgId ?? ""}
        onChange={(e) => {
          document.cookie = `${ACTIVE_ORG_COOKIE}=${encodeURIComponent(e.target.value)}; path=/; max-age=31536000; samesite=lax`;
          router.refresh();
        }}
        className="rounded-lg border border-[#DFDBD2] bg-white px-2 py-1 text-xs text-[#162328]"
      >
        {memberships.map((m) => (
          <option key={m.org_id} value={m.org_id}>
            {m.org_name || m.org_id} ({m.role})
          </option>
        ))}
      </select>
    </label>
  );
}
