/**
 * Cabeceras de seguridad para todas las rutas (auditoría B-08).
 *
 * - frame-ancestors 'none' y X-Frame-Options: DENY evitan el clickjacking sobre emitir y
 *   compartir.
 * - La CSP permite solo lo que usa la aplicación: Supabase (REST, Storage, TUS y realtime),
 *   las teselas de OpenFreeMap, blob: para los workers de MapLibre y las vistas previas de
 *   video, y 'wasm-unsafe-eval' para WebAssembly.
 * - Next.js necesita 'unsafe-inline' en scripts y estilos (sin nonces) y 'unsafe-eval' solo en
 *   desarrollo.
 */
export interface SecurityHeaderOptions {
  supabaseUrl: string;
  isDev: boolean;
}

const MAP_TILES = "https://tiles.openfreemap.org";

function websocketOrigin(httpOrigin: string): string {
  return httpOrigin.replace(/^http(s?):/, (_m, s: string) => `ws${s}:`);
}

export function buildSecurityHeaders({
  supabaseUrl,
  isDev,
}: SecurityHeaderOptions): { key: string; value: string }[] {
  let supabaseOrigin = "";
  try {
    supabaseOrigin = new URL(supabaseUrl).origin;
  } catch {
    supabaseOrigin = "";
  }
  const supabase = supabaseOrigin ? [supabaseOrigin, websocketOrigin(supabaseOrigin)] : [];

  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      "'wasm-unsafe-eval'",
      ...(isDev ? ["'unsafe-eval'"] : []),
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", ...supabase.slice(0, 1), MAP_TILES],
    "font-src": ["'self'", "data:", MAP_TILES],
    "connect-src": ["'self'", ...supabase, MAP_TILES, ...(isDev ? ["ws:"] : [])],
    "media-src": ["'self'", "blob:", ...supabase.slice(0, 1)],
    "worker-src": ["'self'", "blob:"],
    "frame-ancestors": ["'none'"],
    "frame-src": ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
  };
  const csp = Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");

  return [
    { key: "Content-Security-Policy", value: csp },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ];
}
