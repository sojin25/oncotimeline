"""Reads the LOCAL HAPI + Orthanc only (never SIIM). Timelines/patient list cached in memory + data/cache/api/."""
import asyncio
import hashlib
import json
import shutil

import httpx

from .flags import compute_flags
from .local import DICOMWEB_BASE, FHIR_BASE
from .models import PatientSummary, PatientTimeline, Series
from .siim import ROOT
from .timeline import NOT_VIEWABLE, build_timeline

API_CACHE = ROOT / "data" / "cache" / "api"
IMG_CACHE = ROOT / "data" / "cache" / "api" / "img"
SIIM_ORDER = "siimandy siimjoe siimsally siimneela siimravi siimjean siimbibata siimjessica siimjames siimthierry".split()

_http = httpx.AsyncClient(timeout=httpx.Timeout(120, connect=10))
_sem = asyncio.Semaphore(8)
_timelines: dict[str, PatientTimeline] = {}
_locks: dict[str, asyncio.Lock] = {}
_patients: list[PatientSummary] | None = None
_patients_lock = asyncio.Lock()
_instances: dict[tuple[str, str], list[str]] = {}


async def aclose() -> None:
    await _http.aclose()


def clear_cache() -> None:
    _timelines.clear()
    _instances.clear()
    global _patients
    _patients = None
    shutil.rmtree(API_CACHE, ignore_errors=True)


# ---------- HAPI ----------
async def fhir_all(rtype: str, params: dict) -> list[dict]:
    out: list[dict] = []
    url: str | None = f"{FHIR_BASE}/{rtype}"
    p: dict | None = {"_count": 200, **params}
    while url:
        async with _sem:
            r = await _http.get(url, params=p, headers={"Accept": "application/fhir+json"})
        r.raise_for_status()
        b = r.json()
        out += [e["resource"] for e in b.get("entry", []) if "resource" in e]
        url = next((l["url"] for l in b.get("link", []) if l.get("relation") == "next"), None)
        p = None
    return out


async def fhir_search(rtype: str, params: list[tuple[str, str]], max_pages: int = 5) -> tuple[list[dict], bool]:
    """One validated search against the local HAPI (GET only). -> (resources, truncated). Raises httpx errors.
    `next` links are only followed when they point at FHIR_BASE (HAPI may print its own http://localhost:8080/fhir)."""
    out: list[dict] = []
    url: str | None = f"{FHIR_BASE}/{rtype}"
    p: list[tuple[str, str]] | None = [*params, ("_count", "200")]
    for _ in range(max_pages):
        async with _sem:
            r = await _http.get(url, params=p, headers={"Accept": "application/fhir+json"})
        r.raise_for_status()
        b = r.json()
        out += [e["resource"] for e in b.get("entry", []) if "resource" in e]
        nxt = next((l["url"] for l in b.get("link", []) if l.get("relation") == "next"), None)
        if not nxt:
            return out, False
        nxt = nxt.replace("http://localhost:8080/fhir", FHIR_BASE, 1)
        if not nxt.startswith(FHIR_BASE):
            return out, True
        url, p = nxt, None
    return out, True


async def fhir_read(rtype: str, rid: str) -> dict | None:
    async with _sem:
        r = await _http.get(f"{FHIR_BASE}/{rtype}/{rid}", headers={"Accept": "application/fhir+json"})
    if r.status_code in (404, 410):
        return None
    r.raise_for_status()
    return r.json()


# ---------- Orthanc ----------
async def orthanc_studies() -> dict[str, set[str]]:
    async with _sem:
        r = await _http.get(f"{DICOMWEB_BASE}/studies", params={"limit": 5000, "includefield": "00080061"},
                            headers={"Accept": "application/dicom+json"})
    if r.status_code == 204:
        return {}
    r.raise_for_status()
    out: dict[str, set[str]] = {}
    for s in r.json():
        uid = s["0020000D"]["Value"][0]
        out[uid] = set(s.get("00080061", {}).get("Value", []))
    return out


def _val(ds: dict, tag: str, default=None):
    v = ds.get(tag, {}).get("Value")
    return v[0] if v else default


async def orthanc_series(study_uid: str) -> list[Series] | None:
    async with _sem:
        r = await _http.get(f"{DICOMWEB_BASE}/studies/{study_uid}/series", params={"includefield": "00201209"},
                            headers={"Accept": "application/dicom+json"})
    if r.status_code in (204, 404):
        return None
    r.raise_for_status()
    rows = sorted(r.json(), key=lambda d: _val(d, "00200011", 0) or 0)
    return [Series(series_uid=_val(d, "0020000E"), modality=_val(d, "00080060", ""), description=_val(d, "0008103E", ""),
                   instance_count=int(_val(d, "00201209", 0) or 0), viewable=_val(d, "00080060", "") not in NOT_VIEWABLE)
            for d in rows]


async def orthanc_instance_uids(study_uid: str, series_uid: str) -> list[str]:
    key = (study_uid, series_uid)
    if key not in _instances:
        async with _sem:
            r = await _http.get(f"{DICOMWEB_BASE}/studies/{study_uid}/series/{series_uid}/instances",
                                params={"limit": 10000}, headers={"Accept": "application/dicom+json"})
        if r.status_code in (204, 404):
            return []
        r.raise_for_status()
        rows = sorted(r.json(), key=lambda d: _val(d, "00200013", 0) or 0)
        _instances[key] = [_val(d, "00080018") for d in rows]
    return _instances[key]


async def rendered_jpeg(study_uid: str, series_uid: str, index: int) -> bytes | None:
    sops = await orthanc_instance_uids(study_uid, series_uid)
    if not 0 <= index < len(sops):
        return None
    sop = sops[index]
    f = IMG_CACHE / hashlib.sha1(f"{study_uid}/{series_uid}/{sop}".encode()).hexdigest()[:20]
    f = f.with_suffix(".jpg")
    if f.exists():
        return f.read_bytes()
    async with _sem:
        r = await _http.get(f"{DICOMWEB_BASE}/studies/{study_uid}/series/{series_uid}/instances/{sop}/rendered",
                            headers={"Accept": "image/jpeg"})
    if r.status_code != 200:
        return None
    IMG_CACHE.mkdir(parents=True, exist_ok=True)
    f.write_bytes(r.content)
    return r.content


# ---------- timelines ----------
def _tfile(pid: str):
    return API_CACHE / f"timeline_{pid}.json"


async def get_timeline(pid: str) -> PatientTimeline | None:
    """The timeline with flags computed now from the current rules (flags are never stored: a rule change shows at once)."""
    tl = await _load_timeline(pid)
    if tl is not None:
        tl.flags = compute_flags(tl.items)
    return tl


async def _load_timeline(pid: str) -> PatientTimeline | None:
    if pid in _timelines:
        return _timelines[pid]
    lock = _locks.setdefault(pid, asyncio.Lock())
    async with lock:
        if pid in _timelines:
            return _timelines[pid]
        f = _tfile(pid)
        if f.exists():
            tl = PatientTimeline.model_validate_json(f.read_text())
            _timelines[pid] = tl
            return _timelines[pid]
        patient = await fhir_read("Patient", pid)
        if patient is None:
            return None
        siim = pid in SIIM_ORDER
        q = {"patient": pid}
        types = {
            "Condition": q, "Encounter": q, "MedicationRequest": q,
            "DocumentReference": {**q, "_elements": "id,context,date,description,type"},
            "Observation": {**q, "category": "laboratory"},
        }
        if siim:
            types |= {"DiagnosticReport": q, "ImagingStudy": q}
        results = await asyncio.gather(*[fhir_all(t, p) for t, p in types.items()], orthanc_studies())
        res = dict(zip(types, results[:-1]))
        tl = build_timeline(patient, res, results[-1])
        API_CACHE.mkdir(parents=True, exist_ok=True)
        f.write_text(tl.model_dump_json(by_alias=True, exclude={"flags"}))
        _timelines[pid] = tl
        return tl


def _sort_key(p: PatientSummary):
    return (p.source != "siim", SIIM_ORDER.index(p.id) if p.id in SIIM_ORDER else 0, p.name.lower())


async def list_patients() -> list[PatientSummary]:
    global _patients
    if _patients is not None:
        return _patients
    async with _patients_lock:
        if _patients is not None:
            return _patients
        f = API_CACHE / "patients.json"
        if f.exists():
            _patients = [PatientSummary.model_validate(x) for x in json.loads(f.read_text())]
            return _patients
        pts = await fhir_all("Patient", {"_elements": "id"})
        tls = await asyncio.gather(*[get_timeline(p["id"]) for p in pts])
        out = sorted([t.patient for t in tls if t], key=_sort_key)
        API_CACHE.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps([p.model_dump(by_alias=True) for p in out]))
        _patients = out
        return out
