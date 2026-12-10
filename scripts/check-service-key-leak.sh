#!/usr/bin/env bash
# Verifica que SUPABASE_SERVICE_ROLE_KEY no quede en los archivos que se envían al navegador.
# Uso: ./scripts/check-service-key-leak.sh   (después de `pnpm build` en web/). No imprime la clave.
set -euo pipefail
cd "$(dirname "$0")/../web"
KEY="${SUPABASE_SERVICE_ROLE_KEY:-}"
if [ -z "$KEY" ] && [ -f .env.local ]; then
  KEY=$(grep -E '^SUPABASE_SERVICE_ROLE_KEY=' .env.local | head -1 | cut -d= -f2- | tr -d "\"'")
fi
if [ -z "$KEY" ]; then echo "No hay SUPABASE_SERVICE_ROLE_KEY en el entorno ni en web/.env.local"; exit 2; fi
if [ ! -d .next/static ]; then echo "Falta .next/static: corré pnpm build primero"; exit 2; fi
hits=$(grep -rlF -- "$KEY" .next/static public 2>/dev/null | wc -l | tr -d ' ')
names=$(grep -rlF -- "SUPABASE_SERVICE_ROLE_KEY" .next/static 2>/dev/null | wc -l | tr -d ' ')
echo "Archivos del navegador con la clave: $hits · con el nombre de la variable: $names"
[ "$hits" = "0" ] && [ "$names" = "0" ] && echo "OK: la clave no llega al navegador" && exit 0
echo "FALLA: la clave aparece en archivos públicos"; exit 1
