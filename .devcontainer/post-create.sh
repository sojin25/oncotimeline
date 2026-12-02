#!/usr/bin/env bash
# Dev tools only (the app itself runs in docker compose, see deploy/codespaces/). Runs once, when the codespace is created.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
sudo apt-get update -qq && sudo apt-get install -y -qq jq curl >/dev/null
if ! command -v uv >/dev/null; then
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi
(cd backend && uv sync)
(cd frontend && npm ci)
echo "[post-create] done"
