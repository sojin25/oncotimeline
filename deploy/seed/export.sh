#!/usr/bin/env bash
# Export the demo data from the LOCAL HAPI + Orthanc (GET only) into release-asset files.
# Run on the Mac with the local servers up:  bash deploy/seed/export.sh [outdir]
# Output (default deploy/seed/out/, git-ignored). Each file stays under GitHub's 2 GiB release-asset limit:
#   seed-fhir-llm.tar.gz        FHIR resources (all patients, NDJSON per type), prewarmed data/llm answers, manifest.json
#   seed-dicom-<patient>.tar    DICOM instances of one patient (siimandy / siimjoe / siimsally)
# Env: FHIR=http://localhost:8090/fhir  ORTHANC=http://localhost:8042  DICOM_NAMES="SIIM^Andy SIIM^Joe SIIM^Sally"
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
OUT="${1:-$HERE/out}"
FHIR="${FHIR:-http://localhost:8090/fhir}"
ORTHANC="${ORTHANC:-http://localhost:8042}"
DICOM_NAMES="${DICOM_NAMES:-SIIM^Andy SIIM^Joe SIIM^Sally}"
TYPES="Patient Encounter Condition Observation MedicationRequest Procedure DocumentReference DiagnosticReport ImagingStudy Immunization AllergyIntolerance CarePlan"
command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
mkdir -p "$OUT" "$W/pkg/fhir" "$W/pkg/llm"
rm -f "$OUT"/seed-*.tar "$OUT"/seed-*.tar.gz

# ---- FHIR (GET only; follow "next"; drop server-assigned meta so re-import is clean) ----
CLEAN='del(.meta.versionId,.meta.lastUpdated,.meta.source) | if (.meta // null) == {} then del(.meta) else . end'
echo "{}" > "$W/counts.json"
for t in $TYPES; do
  f="$W/pkg/fhir/$t.ndjson"; : > "$f"
  url="$FHIR/$t?_count=200"
  while [ -n "$url" ]; do
    curl -sf -H 'Accept: application/fhir+json' "$url" > "$W/page.json"
    jq -c ".entry[]?.resource | $CLEAN" "$W/page.json" >> "$f"
    url="$(jq -r '[.link[]? | select(.relation=="next") | .url][0] // empty' "$W/page.json")"
    case "$url" in ""|"$FHIR"*|http://localhost:8090/fhir*) ;; *) echo "unexpected next link host; stop" >&2; exit 1;; esac
  done
  n=$(wc -l < "$f" | tr -d ' ')
  jq --arg t "$t" --argjson n "$n" '.[$t]=$n' "$W/counts.json" > "$W/c2.json" && mv "$W/c2.json" "$W/counts.json"
  echo "FHIR $t: $n"
done

# ---- LLM answer cache (no usage.json: the spend counter starts fresh) ----
if [ -d "$ROOT/data/llm" ]; then
  for d in cache notes recorded; do [ -d "$ROOT/data/llm/$d" ] && cp -R "$ROOT/data/llm/$d" "$W/pkg/llm/$d"; done
fi
# Refuse to ship anything that looks like a key.
if grep -rIlE 'sk-[A-Za-z0-9_-]{16,}|"?api[_-]?key"?[[:space:]]*[:=][[:space:]]*"[^"]{8,}|Bearer [A-Za-z0-9._-]{16,}' "$W/pkg/llm" 2>/dev/null; then
  echo "ABORT: a file in data/llm looks like it holds a key" >&2; exit 1
fi
llm_files=$(find "$W/pkg/llm" -type f | wc -l | tr -d ' ')

# ---- DICOM (one tar per patient) ----
dicom_json="[]"
for name in $DICOM_NAMES; do
  pid=""
  for p in $(curl -sf "$ORTHANC/patients" | jq -r '.[]'); do
    n=$(curl -sf "$ORTHANC/patients/$p" | jq -r '.MainDicomTags.PatientName // ""')
    [ "$n" = "$name" ] && pid="$p" && break
  done
  [ -n "$pid" ] || { echo "Orthanc has no patient $name" >&2; exit 1; }
  slug=$(echo "${name#*^}" | tr 'A-Z' 'a-z'); slug="siim$slug"
  D="$W/dicom-$slug/dicom/$slug"; mkdir -p "$D"
  curl -sf "$ORTHANC/patients/$pid/instances" | jq -r '.[].ID' > "$W/ids-$slug.txt"
  total=$(wc -l < "$W/ids-$slug.txt" | tr -d ' ')
  echo "DICOM $slug: $total instances ..."
  # 6 parallel GETs; a failed GET fails the whole export
  xargs -P 6 -I{} sh -c 'curl -sf "$1/instances/$2/file" -o "$3/$2.dcm"' _ "$ORTHANC" {} "$D" < "$W/ids-$slug.txt"
  got=$(ls "$D" | wc -l | tr -d ' ')
  [ "$got" = "$total" ] || { echo "ABORT: $slug expected $total files, got $got" >&2; exit 1; }
  st=$(curl -sf "$ORTHANC/patients/$pid/statistics")
  dicom_json=$(echo "$dicom_json" | jq --arg s "$slug" --argjson st "$st" '. + [{patient:$s, studies:$st.CountStudies, series:$st.CountSeries, instances:$st.CountInstances}]')
  COPYFILE_DISABLE=1 tar -C "$W/dicom-$slug" -cf "$OUT/seed-dicom-$slug.tar" dicom
  rm -rf "$W/dicom-$slug"
done

# ---- manifest + FHIR/LLM tarball ----
jq -n --slurpfile c "$W/counts.json" --argjson d "$dicom_json" --argjson l "$llm_files" \
  --arg at "$(date -u +%FT%TZ)" '{createdAt:$at, fhir:$c[0], dicom:$d, llmFiles:$l}' > "$W/pkg/manifest.json"
COPYFILE_DISABLE=1 tar -C "$W/pkg" -czf "$OUT/seed-fhir-llm.tar.gz" manifest.json fhir llm

echo; echo "== manifest =="; cat "$W/pkg/manifest.json"
echo; echo "== files in $OUT =="; ls -l "$OUT"
