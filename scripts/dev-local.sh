#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if ! docker info >/dev/null 2>&1; then
  echo "Error: Docker Desktop no está corriendo. Abrilo y volvé a ejecutar ./scripts/dev-local.sh"
  exit 1
fi

echo "==> Iniciando Supabase local..."
supabase start >/dev/null

eval "$(supabase status -o env)"

cat > "$ROOT_DIR/web/.env.local" <<EOF
NEXT_PUBLIC_SUPABASE_URL=${API_URL}
NEXT_PUBLIC_SUPABASE_ANON_KEY=${ANON_KEY}
NEXT_PUBLIC_MAP_STYLE_URL=https://tiles.openfreemap.org/styles/liberty
EOF

if [ ! -d "$ROOT_DIR/web/node_modules" ]; then
  echo "==> Instalando dependencias de /web..."
  pnpm --dir "$ROOT_DIR/web" install
fi

echo ""
echo "=================================================================="
echo " Entorno local listo"
echo " Web Next.js:      http://localhost:3000"
echo " Supabase Studio:  ${STUDIO_URL:-http://127.0.0.1:54523}"
echo " Usuario de prueba: piloto@vial.local"
echo " Contraseña:        Piloto2026!"
echo "=================================================================="
echo ""

exec pnpm --dir "$ROOT_DIR/web" dev
