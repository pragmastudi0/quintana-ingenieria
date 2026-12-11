import Link from "next/link";

/** Pestañas que cambian la dirección (cada una carga sus datos en el servidor). */
export function LinkTabs({
  label,
  items,
  current,
}: {
  label: string;
  items: Array<{ value: string; label: string; href: string }>;
  current: string;
}) {
  return (
    <nav aria-label={label} className="-mx-1 mb-5 flex gap-1 overflow-x-auto border-b border-line px-1">
      {items.map((item) => {
        const selected = item.value === current;
        return (
          <Link
            key={item.value}
            href={item.href}
            aria-current={selected ? "page" : undefined}
            className={`-mb-px inline-flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm font-semibold whitespace-nowrap ${
              selected ? "border-primary text-primary" : "border-transparent text-ink-muted hover:text-ink"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
