"""Seed local HAPI + Orthanc. Idempotent.
Usage: uv run python -m app.seed [--fhir] [--synthea] [--synthetic] [--dicom PATIENT...]
No flags = --fhir --synthea --synthetic (no DICOM; DICOM must be asked for by patient id).
"""
import argparse
import asyncio
import json
import re
import time

from . import cache, local
from .ingest import NO_IMAGE, SIIM_PATIENTS
from .siim import ROOT, DICOMWEB, client

TYPES = ["Encounter", "Condition", "Observation", "MedicationRequest", "Procedure", "DocumentReference",
         "DiagnosticReport", "ImagingStudy", "Immunization", "AllergyIntolerance", "CarePlan"]
SYNTHEA_SYSTEM = "https://github.com/synthetichealth/synthea"
PHANTOM_SYSTEM = "urn:facultyadvance:patient-id"
DICOM_DIR = ROOT / "data" / "cache" / "dicom"
SYNTH_DIR = ROOT / "seed" / "synthetic"
MAX_SM_BYTES = 400 * 1024 * 1024  # skip a whole-slide instance bigger than this (uncompressed estimate)


def _tick(label: str, t0: float) -> None:
    print(f"  [{time.monotonic() - t0:6.1f}s] {label}", flush=True)


async def patient_list() -> list[dict]:
    pts = await cache.fhir_search("Patient")
    return [p for p in pts if not any(i.get("system") == PHANTOM_SYSTEM for i in p.get("identifier", []))]


async def seed_patients(ids: list[str], pts_by_id: dict[str, dict], label: str) -> None:
    t0 = time.monotonic()
    total = 0
    for pid in ids:
        res = [pts_by_id[pid]]
        for t in TYPES:
            res += await cache.fhir_search(t, {"patient": pid})
        total += await local.fhir_put_many(res)
        _tick(f"{label} {pid}: {len(res)} resources", t0)
    print(f"{label}: {len(ids)} patients, {total} resources PUT")


async def seed_fhir(synthea: bool, siim_ids: bool) -> None:
    pts = await patient_list()
    by_id = {p["id"]: p for p in pts}
    synthea_ids = sorted(p["id"] for p in pts if any(i.get("system") == SYNTHEA_SYSTEM for i in p.get("identifier", [])))
    print(f"patient list (no PHANTOM): {len(pts)}; synthea: {len(synthea_ids)}")
    if siim_ids:
        await seed_patients(SIIM_PATIENTS, by_id, "siim")
    if synthea:
        await seed_patients(synthea_ids, by_id, "synthea")


async def seed_synthetic() -> None:
    files = sorted(SYNTH_DIR.glob("*.json")) if SYNTH_DIR.exists() else []
    if not files:
        print("synthetic: no seed/synthetic/*.json yet; skipped")
        return
    for f in files:
        bundle = json.loads(f.read_text())
        n = await local.fhir_post_transaction(bundle)
        print(f"synthetic {f.name}: {n} entries")


# ---------- DICOM ----------

def split_multipart(body: bytes, content_type: str) -> list[bytes]:
    m = re.search(r'boundary="?([^";]+)"?', content_type)
    if not m:
        raise RuntimeError("no multipart boundary")
    delim = b"--" + m.group(1).encode()
    parts = []
    for chunk in body.split(delim)[1:]:
        if chunk.startswith(b"--"):
            break
        head, _, data = chunk.partition(b"\r\n\r\n")
        if data.endswith(b"\r\n"):
            data = data[:-2]
        if data:
            parts.append(data)
    return parts


async def wado(path: str) -> list[bytes]:
    resp = await client.get(f"{DICOMWEB}{path}", 'multipart/related; type="application/dicom"')
    cache.stats["network"] += 1
    if resp.status_code != 200:
        raise RuntimeError(f"WADO-RS HTTP {resp.status_code} for {path[:120]}")
    return split_multipart(resp.content, resp.headers.get("Content-Type", ""))


def _est_bytes(inst: dict) -> int:
    g = lambda t: cache.tag_value(inst, t) or 1  # noqa: E731
    try:
        return int(g("00280010")) * int(g("00280011")) * int(g("00280008")) * 3
    except (TypeError, ValueError):
        return 0


async def dicom_patient(pid: str, stats: dict) -> None:
    t0 = time.monotonic()
    studies = await cache.fhir_search("ImagingStudy", {"patient": pid})
    uids = sorted({(i.get("value") or "").removeprefix("urn:oid:") for s in studies
                   for i in s.get("identifier", []) if i.get("system") == "urn:dicom:uid"} - {""})
    print(f"dicom {pid}: {len(uids)} studies")
    for suid in uids:
        for se in await cache.qido_series(suid):
            seuid = cache.tag_value(se, "0020000E")
            mod = cache.tag_value(se, "00080060")
            if not seuid or not mod or str(mod).startswith("RT") or (mod in NO_IMAGE and mod not in ("SM", "XC")):
                stats["skipped_series"] += 1
                continue
            d = DICOM_DIR / suid / seuid
            done = d / "_complete"
            if not done.exists():
                d.mkdir(parents=True, exist_ok=True)
                if mod in ("SM", "XC"):  # one representative instance
                    insts = await cache.qido_instances(suid, seuid)
                    if not insts:
                        continue
                    inst = insts[len(insts) // 2]
                    if _est_bytes(inst) > MAX_SM_BYTES:
                        print(f"  skip {mod} series (est {_est_bytes(inst) / 1e6:.0f} MB)")
                        stats["skipped_series"] += 1
                        continue
                    sop = cache.tag_value(inst, "00080018")
                    blobs = await wado(f"/studies/{suid}/series/{seuid}/instances/{sop}")
                else:
                    blobs = await wado(f"/studies/{suid}/series/{seuid}")
                for n, b in enumerate(blobs):
                    (d / f"{n:05d}.dcm").write_bytes(b)
                done.write_text(str(len(blobs)))
            files = sorted(d.glob("*.dcm"))
            nbytes = sum(f.stat().st_size for f in files)
            stats["instances"] += len(files)
            stats["mb"] += nbytes / 1e6
            up = d / "_uploaded"
            if not up.exists():
                for f in files:
                    await local.orthanc_post_instance(f.read_bytes())
                up.write_text("ok")
            _tick(f"{pid} {mod} series: {len(files)} inst, {nbytes / 1e6:.1f} MB", t0)


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fhir", action="store_true", help="the 10 SIIM patients -> HAPI")
    ap.add_argument("--synthea", action="store_true", help="the 40 Synthea patients -> HAPI")
    ap.add_argument("--synthetic", action="store_true", help="seed/synthetic/*.json -> HAPI")
    ap.add_argument("--dicom", nargs="*", metavar="PATIENT", help="FHIR patient ids, e.g. siimandy siimjoe siimsally")
    a = ap.parse_args()
    if not (a.fhir or a.synthea or a.synthetic or a.dicom):
        a.fhir = a.synthea = a.synthetic = True
    t0 = time.monotonic()
    try:
        if a.fhir or a.synthea:
            await seed_fhir(a.synthea, a.fhir)
        if a.synthetic:
            await seed_synthetic()
        if a.dicom:
            stats = {"instances": 0, "mb": 0.0, "skipped_series": 0}
            for pid in a.dicom:
                await dicom_patient(pid, stats)
            print(f"dicom total: {stats['instances']} instances, {stats['mb']:.1f} MB, skipped series {stats['skipped_series']}")
        print(f"done in {time.monotonic() - t0:.0f}s; siim_network_requests={client.network_requests} cache_hits={cache.stats['cache_hits']}")
    finally:
        for f in (ROOT / "data" / "cache" / "api").glob("*.json"):  # API timeline/list cache is stale after seeding
            f.unlink()
        await client.aclose()
        await local.aclose()


if __name__ == "__main__":
    asyncio.run(main())
