#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if ! docker info >/dev/null 2>&1; then
  echo "Error: Docker Desktop no está corriendo."
  exit 1
fi

supabase start >/dev/null
eval "$(supabase status -o env)"

export SUPABASE_URL="http://host.docker.internal:54521"
export SUPABASE_SERVICE_ROLE_KEY="${SERVICE_ROLE_KEY}"
export DATABASE_URL="postgresql://postgres:postgres@host.docker.internal:54522/postgres"
export WORKER_ID="${WORKER_ID:-docker-cpu-1}"
export LEASE_SECONDS="${LEASE_SECONDS:-60}"
export HEARTBEAT_INTERVAL_SECONDS="${HEARTBEAT_INTERVAL_SECONDS:-15}"
export POLL_INTERVAL_SECONDS="${POLL_INTERVAL_SECONDS:-2}"
export SIMULATE_STEP_DELAY_SECONDS="${SIMULATE_STEP_DELAY_SECONDS:-0}"
export MODEL_PATH="${MODEL_PATH:-/app/models/rfdetr_rdd2022.onnx}"
export MODEL_METADATA_PATH="${MODEL_METADATA_PATH:-/app/models/rfdetr_rdd2022.json}"
export MODEL_CONFIDENCE_THRESHOLD="${MODEL_CONFIDENCE_THRESHOLD:-0.25}"

echo "==> Levantando worker en Docker ($WORKER_ID) con MODEL_PATH=$MODEL_PATH (umbral=$MODEL_CONFIDENCE_THRESHOLD) conectado a puertos 54521/54522..."
exec docker compose -f "$ROOT_DIR/worker/docker-compose.yml" up --build "$@"
