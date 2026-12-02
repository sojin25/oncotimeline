#!/usr/bin/env bash
# Wake the live codespace, make port 8080 public again, and check the app from outside.
# Run on the owner's Mac:  bash deploy/codespaces/wake.sh [codespace-name]
# Needs: gh logged in with the "codespace" scope. Makes no AI calls.
set -uo pipefail
CS="${1:-onco-live-rpvpx66jr6x3prgv}"
URL="https://$CS-8080.app.github.dev"

echo "[wake] state: $(gh codespace view -c "$CS" --json state --jq .state 2>&1)"
# Opening an SSH session starts a stopped codespace; post-start runs up.sh in the remembered mode.
for i in 1 2 3 4 5 6; do
  gh codespace ssh -c "$CS" -- 'echo up' >/dev/null 2>&1 && break
  sleep 20
done
echo "[wake] state: $(gh codespace view -c "$CS" --json state --jq .state 2>&1)"

# The app needs a few minutes after a cold start (containers come back, no re-import).
ok=""
for i in $(seq 1 30); do
  code=$(gh codespace ssh -c "$CS" -- 'curl -s -m 5 -o /dev/null -w "%{http_code}" localhost:8080/api/public-config' 2>/dev/null | tail -1)
  [ "$code" = "200" ] && { ok=1; break; }
  # If the containers did not come back by themselves, start them in the remembered mode.
  [ "$i" = "8" ] && gh codespace ssh -c "$CS" -- 'bash -lc "cd /workspaces/rsna-hackathon-tsukurad && (setsid nohup bash deploy/codespaces/up.sh > /tmp/up-wake.log 2>&1 < /dev/null &)"' >/dev/null 2>&1
  sleep 20
done
[ -n "$ok" ] || { echo "[wake] ERROR: the app did not answer inside the codespace"; exit 1; }

# Only a server in public mode may be exposed: in normal mode the Settings API is open to anyone who can reach the port.
inner=$(gh codespace ssh -c "$CS" -- 'curl -s -m 5 localhost:8080/api/public-config' 2>/dev/null | tail -1)
case "$inner" in
  *'"publicMode":true'*) gh codespace ports visibility 8080:public -c "$CS" >/dev/null 2>&1 ;;
  *) gh codespace ports visibility 8080:private -c "$CS" >/dev/null 2>&1
     echo "[wake] ERROR: the app is NOT in public mode; the port was set to private. Run: bash deploy/codespaces/up.sh public (inside the codespace), then this script again."
     exit 1 ;;
esac
sleep 3
cfg=$(curl -s -m 20 "$URL/api/public-config")
n=$(curl -s -m 30 "$URL/api/patients" | jq 'length' 2>/dev/null)
echo "[wake] public-config: $cfg"
echo "[wake] patients: ${n:-?}"
case "$cfg" in
  *'"publicMode":true'*) echo "[wake] OK: $URL" ;;
  *) echo "[wake] WARNING: not in public mode or not reachable from outside: $URL"; exit 1 ;;
esac
