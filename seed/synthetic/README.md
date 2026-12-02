# Synthetic clinical add-ons

These files are **synthetic add-ons written for the demo**. They are not SIIM data and do not describe real patients.

- `siimandy.json`, `siimjoe.json`, `siimsally.json`: FHIR R5 transaction Bundles (PUT entries) with Encounters, progress-note DocumentReferences, laboratory Observations and MedicationRequests.
- Every resource carries `meta.tag` `urn:tsukurad:synthetic|synthetic-addon`.
- Dates and statements are anchored to the dates and impressions of the SIIM mock patients' imaging and reports; nothing is added beyond them except invented routine clinical context (visits, labs, medications).
- Regenerate with `uv run seed/synthetic/generate.py` (deterministic, fixed seeds).
