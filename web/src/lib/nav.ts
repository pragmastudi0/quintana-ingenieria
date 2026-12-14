/**
 * Navegación por rol (docs/UX_REDISENO.md §3.1). Se oculta lo que el rol no usa; los
 * permisos reales los sigue aplicando la base (RLS y user_has_role).
 */
export type NavIcon =
  | "home" | "surveys" | "review" | "routes" | "marking" | "reports"
  | "users" | "models" | "verify" | "about" | "plus" | "more";

export interface NavItem {
  label: string;
  href: string;
  icon: NavIcon;
  badge?: "pending";
}

export interface NavSection {
  title: string | null;
  items: NavItem[];
}

const I = {
  inicio: { label: "Inicio", href: "/panel", icon: "home" },
  relevamientos: { label: "Relevamientos", href: "/relevamientos", icon: "surveys" },
  revision: { label: "Revisión", href: "/revision", icon: "review", badge: "pending" },
  rutas: { label: "Rutas", href: "/rutas", icon: "routes" },
  demarcacion: { label: "Demarcación", href: "/demarcacion", icon: "marking" },
  informes: { label: "Informes", href: "/informes", icon: "reports" },
  usuarios: { label: "Usuarios", href: "/admin/usuarios", icon: "users" },
  modelos: { label: "Modelos y licencias", href: "/admin/modelos", icon: "models" },
  verificar: { label: "Verificar un archivo", href: "/verificar", icon: "verify" },
  acerca: { label: "Acerca de", href: "/acerca", icon: "about" },
  nuevo: { label: "Nuevo", href: "/relevamientos/nuevo", icon: "plus" },
} satisfies Record<string, NavItem>;

export function navFor(role: string | null | undefined): NavSection[] {
  const footer: NavSection = { title: null, items: [I.acerca] };
  switch (role) {
    case "admin":
      return [
        { title: null, items: [I.inicio, I.relevamientos, I.revision, I.rutas, I.demarcacion, I.informes] },
        { title: "Administración", items: [I.usuarios, I.modelos, I.verificar] },
        footer,
      ];
    case "validator":
      return [{ title: null, items: [I.inicio, I.relevamientos, I.revision, I.rutas, I.demarcacion, I.informes] }, footer];
    case "viewer":
      return [{ title: null, items: [I.inicio, I.relevamientos, I.rutas, I.demarcacion, I.informes] }, footer];
    case "client_reader":
      return [{ title: null, items: [I.informes, I.verificar] }, footer];
    case "operator":
    default:
      return [{ title: null, items: [I.inicio, I.relevamientos] }, footer];
  }
}

export const MORE_ITEM: NavItem = { label: "Más", href: "#mas", icon: "more" };

/** Barra inferior del celular: 3 accesos según el rol + «Más». */
export function bottomNavFor(role: string | null | undefined): NavItem[] {
  switch (role) {
    case "admin":
    case "validator":
      return [I.inicio, I.revision, I.relevamientos, MORE_ITEM];
    case "viewer":
      return [I.inicio, I.relevamientos, I.informes, MORE_ITEM];
    case "client_reader":
      return [I.informes, I.verificar, MORE_ITEM];
    case "operator":
    default:
      return [I.inicio, I.relevamientos, I.nuevo, MORE_ITEM];
  }
}

export const ROLE_LABELS: Record<string, string> = {
  admin: "Administrador",
  validator: "Ingeniero",
  operator: "Operador",
  viewer: "Lectura",
  client_reader: "Lector del comitente",
};

/** Ítem activo: el de prefijo más largo que coincide con la ruta. */
export function isActive(href: string, pathname: string): boolean {
  if (href === "/panel") return pathname === "/panel";
  return pathname === href || pathname.startsWith(`${href}/`);
}
