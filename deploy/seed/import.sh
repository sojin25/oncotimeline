#!/usr/bin/env bash
# Load the demo data into the (already running) HAPI + Orthanc. Idempotent: does nothing when the servers already
# hold what the manifest says. Never talks to SIIM.
#   HAPI_URL     default http://localhost:18090/fhir
#   ORTHANC_URL  default http://localhost:18042
#   APP_DATA     default <repo>/deploy/codespaces/data   (LLM answers go to $APP_DATA/llm)
#   SEED_SRC     a directory that already holds the seed-*.tar* files (skips the download)
#   SEED_TAG     release tag to download, default seed-v1 (private repo release; uses `gh`, a Codespace has a token)
# Exit 0 also when the seed files are missing (the app then starts with empty data and says so); exit 1 on a load error.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
HAPI_URL="${HAPI_URL:-http://localhost:18090/fhir}"
ORTHANC_URL="${ORTHANC_URL:-http://localhost:18042}"
APP_DATA="${APP_DATA:-$ROOT/deploy/codespaces/data}"
SEED_TAG="${SEED_TAG:-seed-v1}"
DL="$HERE/dl"
ORDER="Patient Encounter Condition Observation MedicationRequest Procedure DocumentReference DiagnosticReport ImagingStudy Immunization AllergyIntolerance CarePlan"
say() { echo "[seed] $*"; }

for c in curl jq tar; do command -v $c >/dev/null || { say "ERROR: $c is required"; exit 1; }; done

wait_for() { # url label
  for _ in $(seq 1 120); do curl -sf -o /dev/null "$1" && return 0; sleep 3; done
  say "ERROR: $2 did not become ready ($1)"; return 1
}
wait_for "$HAPI_URL/metadata" HAPI || exit 1
wait_for "$ORTHANC_URL/system" Orthanc || exit 1

fhir_total() { curl -sf "$HAPI_URL/$1?_summary=count" -H 'Accept: application/fhir+json' | jq -r '.total // 0'; }
dicom_total() { curl -sf "$ORTHANC_URL/statistics" | jq -r '.CountInstances // 0'; }

mkdir -p "$APP_DATA"
KNOWN="$APP_DATA/seed-manifest.json"
matches() { # manifest.json -> 0 when the servers already hold it
  local m="$1" t want have
  for t in Patient Observation DiagnosticReport; do
    want=$(jq -r --arg t "$t" '.fhir[$t]' "$m"); have=$(fhir_total "$t")
    [ "$want" = "$have" ] || return 1
  done
  want=$(jq -r '[.dicom[].instances] | add // 0' "$m"); have=$(dicom_total)
  [ "$want" = "$have" ]
}
if [ -f "$KNOWN" ] && matches "$KNOWN"; then
  say "already loaded ($(jq -r '.createdAt' "$KNOWN")); nothing to do"; exit 0
fi

# ---- get the files ----
SRC="${SEED_SRC:-}"
if [ -z "$SRC" ]; then
  SRC="$DL"; mkdir -p "$SRC"
  repo="${GITHUB_REPOSITORY:-}"
  [ -n "$repo" ] || repo=$(git -C "$ROOT" remote get-url origin 2>/dev/null | sed -E 's#(git@github.com:|https://github.com/)##; s#\.git$##')
  if ! command -v gh >/dev/null; then say "WARNING: gh is not installed; cannot download the seed. Start continues with EMPTY data."; exit 0; fi
  say "downloading release $SEED_TAG from ${repo:-?} (this is a few GB; it can take several minutes) ..."
  if ! gh release download "$SEED_TAG" -R "$repo" -D "$SRC" --pattern 'seed-*' --clobber; then
    say "WARNING: could not download release '$SEED_TAG' of '$repo'."
    say "         The owner must upload the files from deploy/seed/out/ as release assets with that tag (see deploy/codespaces/README.md)."
    say "         The app starts with EMPTY data. Fix it, then run: bash deploy/codespaces/up.sh"
    exit 0
  fi
fi
[ -f "$SRC/seed-fhir-llm.tar.gz" ] || { say "WARNING: $SRC/seed-fhir-llm.tar.gz is missing; EMPTY data."; exit 0; }

X="$HERE/dl/x"; rm -rf "$X"; mkdir -p "$X"; trap 'rm -rf "$X"' EXIT
tar -C "$X" -xzf "$SRC/seed-fhir-llm.tar.gz" || { say "ERROR: cannot unpack seed-fhir-llm.tar.gz"; exit 1; }
M="$X/manifest.json"
say "manifest: $(jq -c '{createdAt, fhir, dicom}' "$M")"

# ---- FHIR: transactions of 100 PUTs (idempotent) ----
post_chunk() { # file
  local code
  code=$(jq -cs '{resourceType:"Bundle",type:"transaction",entry:map({resource:.,request:{method:"PUT",url:(.resourceType+"/"+.id)}})}' "$1" \
    | curl -s -o "$1.out" -w '%{http_code}' -X POST "$HAPI_URL" -H 'Content-Type: application/fhir+json' --data-binary @-)
  [ "$code" -lt 300 ] || { echo "[seed] ERROR: HAPI HTTP $code for $1: $(head -c 300 "$1.out")" >&2; return 1; }
}
export -f post_chunk; export HAPI_URL
for t in $ORDER; do
  f="$X/fhir/$t.ndjson"; [ -s "$f" ] || continue
  rm -rf "$X/chunks"; mkdir -p "$X/chunks"; split -l 100 -a 4 "$f" "$X/chunks/c"
  ls "$X"/chunks/c* | grep -v '\.out$' | xargs -P 3 -n 1 bash -c 'post_chunk "$0"' || { say "ERROR: loading $t failed"; exit 1; }
  say "FHIR $t: $(wc -l < "$f" | tr -d ' ') sent"
done

# ---- DICOM ----
post_dcm() { # file
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$ORTHANC_URL/instances" -H 'Content-Type: application/dicom' --data-binary @"$1")
  [ "$code" = 200 ] || { echo "[seed] ERROR: Orthanc HTTP $code for $1" >&2; return 1; }
}
export -f post_dcm; export ORTHANC_URL
for tf in "$SRC"/seed-dicom-*.tar; do
  [ -f "$tf" ] || continue
  D="$X/dicom-in"; rm -rf "$D"; mkdir -p "$D"; tar -C "$D" -xf "$tf" || { say "ERROR: cannot unpack $tf"; exit 1; }
  find "$D" -name '*.dcm' ! -name '._*' -print0 | xargs -0 -P 4 -n 1 bash -c 'post_dcm "$0"' || { say "ERROR: loading $(basename "$tf") failed"; exit 1; }
  say "DICOM $(basename "$tf"): $(find "$D" -name '*.dcm' ! -name '._*' | wc -l | tr -d ' ') instances sent"
  rm -rf "$D"
done

# ---- prewarmed LLM answers (existing files and usage.json are kept) ----
find "$X/llm" "$X/fhir" -name '._*' -type f -delete 2>/dev/null  # macOS tar leftovers
if [ -d "$X/llm" ]; then mkdir -p "$APP_DATA/llm"; cp -Rn "$X/llm/." "$APP_DATA/llm/"; say "LLM cache: $(find "$X/llm" -type f | wc -l | tr -d ' ') files"; fi
rm -rf "$APP_DATA/cache/api"   # the backend must rebuild its patient list / timelines from the new data

if matches "$M"; then cp "$M" "$KNOWN"; say "done; server counts match the manifest"
else say "ERROR: server counts do NOT match the manifest after loading"; exit 1; fi
