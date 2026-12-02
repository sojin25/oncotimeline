#!/usr/bin/env bash
# Runs at every codespace start: data servers -> load demo data (first time) -> app on port 8080.
# Mode (normal/public) is remembered in deploy/codespaces/data/mode; change it with: bash deploy/codespaces/up.sh public
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
bash deploy/codespaces/up.sh
