#!/usr/bin/env bash
# Start (or restart) OncoTimeline in a codespace:  bash deploy/codespaces/up.sh [normal|public]
# The mode is remembered in deploy/codespaces/data/mode, so a codespace restart keeps it.
#   normal  Settings API on (a judge pastes their own key); keep the port Private.
#   public  PUBLIC_MODE=1, LIVE_UNTIL, $30 total budget, Settings API = 404, per-IP limit. Safe to make the port Public.
# Env: APP_PORT (8080) HAPI_PORT (18090) ORTHANC_PORT (18042) COMPOSE_PROJECT_NAME (oncotimeline)
#      SEED_SRC (local seed dir)  SKIP_SEED=1  LIVE_UNTIL / LLM_TOTAL_LIMIT_USD (override the defaults)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
mkdir -p data
export APP_PORT="${APP_PORT:-8080}" HAPI_PORT="${HAPI_PORT:-18090}" ORTHANC_PORT="${ORTHANC_PORT:-18042}"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-oncotimeline}"
export APP_UID="$(id -u)" APP_GID="$(id -g)"

MODE="${1:-$(cat data/mode 2>/dev/null || echo "${ONCO_MODE:-normal}")}"
case "$MODE" in normal|public) ;; *) echo "mode must be normal or public" >&2; exit 2;; esac
echo "$MODE" > data/mode

# The browser origin of the forwarded port (used for CORS). Derived from the Codespaces variables.
if [ -n "${CODESPACE_NAME:-}" ]; then
  export PUBLIC_ORIGIN="https://${CODESPACE_NAME}-${APP_PORT}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
else
  export PUBLIC_ORIGIN="http://localhost:${APP_PORT}"
fi
if [ "$MODE" = public ]; then
  export PUBLIC_MODE=1 LIVE_UNTIL="${LIVE_UNTIL:-2026-12-04T18:00:00-06:00}" LLM_TOTAL_LIMIT_USD="${LLM_TOTAL_LIMIT_USD:-30}"
else
  export PUBLIC_MODE="" LIVE_UNTIL="" LLM_TOTAL_LIMIT_USD="${LLM_TOTAL_LIMIT_USD:-60}"
fi
echo "[up] mode=$MODE origin=$PUBLIC_ORIGIN live_until=${LIVE_UNTIL:-none} total_limit=$LLM_TOTAL_LIMIT_USD key_set=$([ -n "${ANTHROPIC_API_KEY:-}" ] && echo yes || echo no)"

# docker daemon (docker-in-docker may need a few seconds after the codespace starts)
for _ in $(seq 1 40); do docker info >/dev/null 2>&1 && break; sleep 3; done
docker info >/dev/null 2>&1 || { echo "[up] docker daemon is not available" >&2; exit 1; }

# 1) data servers first; the backend must not cache an empty patient list
docker compose up -d hapi orthanc
if [ "${SKIP_SEED:-}" != 1 ]; then
  HAPI_URL="http://localhost:${HAPI_PORT}/fhir" ORTHANC_URL="http://localhost:${ORTHANC_PORT}" APP_DATA="$PWD/data" \
    bash ../seed/import.sh
fi
# 2) app (backend + Caddy in one network namespace; recreate both together)
docker compose up -d --build --force-recreate backend web
for _ in $(seq 1 60); do curl -sf -o /dev/null "http://localhost:${APP_PORT}/api/health" && break; sleep 2; done
curl -sf "http://localhost:${APP_PORT}/api/health" >/dev/null && echo "[up] ready: $PUBLIC_ORIGIN (port ${APP_PORT})" \
  || { echo "[up] the app did not answer on port ${APP_PORT}; see: docker compose -f deploy/codespaces/docker-compose.yml logs" >&2; exit 1; }
