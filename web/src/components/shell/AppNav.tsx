"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { OrgSwitcher } from "@/components/OrgSwitcher";
import { SignOutButton } from "@/components/SignOutButton";
import type { ActiveMembership } from "@/lib/active-org";
import { bottomNavFor, isActive, navFor, type NavItem } from "@/lib/nav";
import { NavIcon } from "./NavIcon";

interface AppNavProps {
  role: string | null;
  pendingCount: number;
  userLabel: string;
  roleLabel: string;
  orgName: string;
  memberships: ActiveMembership[];
  activeOrgId: string | null;
}

function badgeText(item: NavItem, pending: number) {
  return item.badge === "pending" && pending > 0 ? pending : null;
}

/** Barra lateral (escritorio y tablet) y barra inferior (celular). */
export function AppNav({ role, pendingCount, userLabel, roleLabel, orgName, memberships, activeOrgId }: AppNavProps) {
  const pathname = usePathname() ?? "";
  const sections = navFor(role);
  const bottom = bottomNavFor(role);
  const [moreOpen, setMoreOpen] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => setMoreOpen(false), [pathname]);
  useEffect(() => {
    if (moreOpen) sheetRef.current?.querySelector<HTMLElement>("a,button")?.focus();
  }, [moreOpen]);

  const link = (item: NavItem, compact = false) => {
    const active = isActive(item.href, pathname);
    const badge = badgeText(item, pendingCount);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active ? "page" : undefined}
        aria-label={badge ? `${item.label}, ${badge} pendientes` : undefined}
        title={compact ? item.label : undefined}
        className={`flex min-h-11 items-center gap-3 rounded-[var(--radius-md)] px-3 text-sm font-medium transition ${
          active ? "bg-primary text-on-primary" : "text-ink hover:bg-surface-muted"
        }`}
      >
        <NavIcon name={item.icon} />
        <span className={compact ? "sr-only lg:not-sr-only" : ""}>{item.label}</span>
        {badge !== null && (
          <span
            aria-hidden="true"
            className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${
              active ? "bg-on-primary text-primary" : "bg-warn-soft text-warn"
            } ${compact ? "hidden lg:inline" : ""}`}
          >
            {badge}
          </span>
        )}
      </Link>
    );
  };

  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-16 flex-col border-r border-line bg-surface md:flex lg:w-60">
        <div className="flex h-16 items-center gap-2 border-b border-line px-4">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-primary text-sm font-bold text-on-primary">Q</span>
          <span className="hidden text-sm leading-tight font-semibold text-ink lg:block">
            Quintana
            <span className="block text-xs font-normal text-ink-muted">Gestión vial</span>
          </span>
        </div>
        <nav aria-label="Principal" className="flex flex-1 flex-col gap-4 overflow-y-auto px-2 py-4">
          {sections.map((s, i) => (
            <div key={s.title ?? `s${i}`} className={`space-y-1 ${i === sections.length - 1 ? "mt-auto" : ""}`}>
              {s.title && <p className="hidden px-3 pb-1 text-xs font-semibold tracking-wide text-ink-muted uppercase lg:block">{s.title}</p>}
              {s.items.map((item) => link(item, true))}
            </div>
          ))}
        </nav>
        <div className="hidden space-y-2 border-t border-line p-4 lg:block">
          <OrgSwitcher memberships={memberships} activeOrgId={activeOrgId} />
          <p className="truncate text-sm font-medium text-ink">{userLabel}</p>
          <p className="text-xs text-ink-muted">
            {roleLabel}
            {orgName ? ` · ${orgName}` : ""}
          </p>
          <SignOutButton />
        </div>
      </aside>

      <nav aria-label="Accesos rápidos" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
        {bottom.map((item) => {
          const badge = badgeText(item, pendingCount);
          if (item.href === "#mas") {
            return (
              <button
                key="mas"
                type="button"
                aria-expanded={moreOpen}
                aria-haspopup="dialog"
                onClick={() => setMoreOpen((v) => !v)}
                className="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-medium text-ink-muted"
              >
                <NavIcon name="more" />
                Más
              </button>
            );
          }
          const active = isActive(item.href, pathname);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-medium ${active ? "text-primary" : "text-ink-muted"}`}
            >
              <NavIcon name={item.icon} />
              {item.label}
              {badge !== null && (
                <span className="absolute top-1.5 left-1/2 ml-2 rounded-full bg-warn px-1.5 text-[10px] leading-4 font-bold text-white">{badge}</span>
              )}
            </Link>
          );
        })}
      </nav>

      {moreOpen && (
        <div className="fixed inset-0 z-40 md:hidden" onClick={() => setMoreOpen(false)}>
          <div className="absolute inset-0 bg-ink/40" aria-hidden="true" />
          <div
            ref={sheetRef}
            role="dialog"
            aria-modal="true"
            aria-label="Más secciones"
            onKeyDown={(e) => e.key === "Escape" && setMoreOpen(false)}
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-x-0 bottom-0 max-h-[80vh] space-y-3 overflow-y-auto rounded-t-[var(--radius-lg)] bg-surface p-4 pb-[calc(env(safe-area-inset-bottom)+1rem)]"
          >
            {sections.map((s, i) => (
              <div key={s.title ?? `m${i}`} className="space-y-1">
                {s.title && <p className="px-3 text-xs font-semibold tracking-wide text-ink-muted uppercase">{s.title}</p>}
                {s.items.map((item) => link(item))}
              </div>
            ))}
            <div className="space-y-2 border-t border-line pt-3">
              <OrgSwitcher memberships={memberships} activeOrgId={activeOrgId} />
              <p className="text-sm font-medium text-ink">{userLabel}</p>
              <p className="text-xs text-ink-muted">{roleLabel}</p>
              <SignOutButton />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
