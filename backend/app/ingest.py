"""Warm the cache. Usage: uv run python -m app.ingest [--list] [--images] [patient_ids...]"""
import argparse
import asyncio

from . import cache
from .siim import client

SIIM_PATIENTS = "siimandy siimjoe siimsally siimneela siimravi siimjean siimbibata siimjessica siimjames siimthierry".split()
NO_IMAGE = {"SM", "XC", "OP", "OPT", "KO", "PR", "RTSTRUCT", "RTPLAN", "RTDOSE", "SR", "DOC", "ANN", "OAM"}

# resource -> search parameter linking it to the patient
RESOURCES = {
    "Condition": "patient",
    "DiagnosticReport": "patient",
    "ImagingStudy": "patient",
    "Procedure": "patient",
    "Observation": "patient",
    "DocumentReference": "patient",
}


async def ingest_patient(pid: str, images: bool) -> dict:
    out: dict = {"patient": pid}
    p = await cache.fhir_read("Patient", pid)
    out["Patient"] = 1 if p else 0
    for rtype, param in RESOURCES.items():
        out[rtype] = len(await cache.fhir_search(rtype, {param: pid}))
    mrn = ((p or {}).get("identifier") or [{}])[0].get("value") or pid  # DICOM PatientID = FHIR identifier (MRN), not the FHIR id
    out["dicom_patient_id"] = mrn
    studies = await cache.qido_studies(mrn)
    out["qido_studies"] = len(studies)
    n_series = n_inst = n_img = 0
    for st in studies:
        suid = cache.tag_value(st, "0020000D")
        if not suid:
            continue
        for se in await cache.qido_series(suid):
            n_series += 1
            seuid = cache.tag_value(se, "0020000E")
            modality = cache.tag_value(se, "00080060")
            if not seuid:
                continue
            insts = await cache.qido_instances(suid, seuid)
            n_inst += len(insts)
            if images and insts and modality not in NO_IMAGE:
                mid = insts[len(insts) // 2]
                sop = cache.tag_value(mid, "00080018")
                try:
                    await cache.rendered_image(suid, seuid, sop)
                    n_img += 1
                except Exception as e:  # keep going; report
                    print(f"  image failed {pid} {modality}: {type(e).__name__}: {e}")
    out.update(qido_series=n_series, qido_instances=n_inst, images=n_img)
    return out


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("patients", nargs="*")
    ap.add_argument("--images", action="store_true", help="one middle rendered frame per viewable series")
    ap.add_argument("--list", action="store_true", help="cache all Patient resources (one paged search)")
    a = ap.parse_args()
    try:
        if a.list:
            pts = await cache.fhir_search("Patient")
            print(f"patient list: {len(pts)} Patient resources")
        if a.list and not a.patients:
            pass
        else:
            for pid in a.patients or SIIM_PATIENTS:
                print(await ingest_patient(pid, a.images))
        print(f"network_requests={client.network_requests} cache_hits={cache.stats['cache_hits']}")
    finally:
        await client.aclose()


if __name__ == "__main__":
    asyncio.run(main())
