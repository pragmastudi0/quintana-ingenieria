import type { ReactNode } from "react";

export function Card({ children, className = "", as: Tag = "section" }: { children: ReactNode; className?: string; as?: "section" | "div" | "article" }) {
  return <Tag className={`rounded-[var(--radius-lg)] border border-line bg-surface p-5 shadow-sm ${className}`}>{children}</Tag>;
}

export function CardTitle({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <h2 className={`text-base font-semibold text-ink ${className}`}>{children}</h2>;
}
