"""Disk cache (cache-first) + helpers for FHIR and DICOMweb. Cache lives in repo-root data/cache/."""
import hashlib
import json
import re
from pathlib import Path
from urllib.parse import urlencode, urlsplit, parse_qsl

from .siim import BASE, DICOMWEB, FHIR, ROOT, SiimError, client, rewrite_next

CACHE = ROOT / "data" / "cache"
FHIR_DIR = CACHE / "fhir"
DICOM_DIR = CACHE / "dicomweb"
IMG_DIR = CACHE / "img"

MAX_PAGES = 30
PAGE_SIZE = 200

stats = {"cache_hits": 0, "network": 0}


def _path_for(directory: Path, key: str, ext: str) -> Path:
    digest = hashlib.sha1(key.encode()).hexdigest()[:10]
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", key)[:100]
    return directory / f"{safe}__{digest}.{ext}"


def _canon(path: str, params: dict | None) -> str:
    q = sorted((k, str(v)) for k, v in (params or {}).items())
    return path + ("?" + urlencode(q) if q else "")


async def _cached_json(directory: Path, key: str, url: str, accept: str, params: dict | None = None):
    p = _path_for(directory, key, "json")
    if p.exists():
        stats["cache_hits"] += 1
        return json.loads(p.read_text())
    resp = await client.get(url, accept, params)
    stats["network"] += 1
    if resp.status_code == 404:
        return None
    if resp.status_code == 204:  # QIDO: no match
        data = []
    elif resp.status_code != 200:
        raise SiimError(f"HTTP {resp.status_code} for {urlsplit(url).path}")
    else:
        data = resp.json()
    directory.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data, ensure_ascii=False))
    return data


FHIR_ACCEPT = "application/fhir+json"
DICOM_ACCEPT = "application/dicom+json"


async def fhir_read(rtype: str, rid: str) -> dict | None:
    return await _cached_json(FHIR_DIR, f"{rtype}/{rid}", f"{FHIR}/{rtype}/{rid}", FHIR_ACCEPT)


async def fhir_search(resource: str, params: dict | None = None, max_pages: int = MAX_PAGES) -> list[dict]:
    """All resources of a search (follows Bundle.link[next]). Pages are cached under the query key."""
    params = {"_count": PAGE_SIZE, **(params or {})}
    resources: list[dict] = []
    key = _canon(resource, params)
    url, p = f"{FHIR}/{resource}", params
    for page in range(max_pages):
        bundle = await _cached_json(FHIR_DIR, f"{key}#p{page}", url, FHIR_ACCEPT, p)
        if not bundle:
            break
        resources += [e["resource"] for e in bundle.get("entry", []) if "resource" in e]
        nxt = next((l["url"] for l in bundle.get("link", []) if l.get("relation") == "next"), None)
        if not nxt:
            break
        url, p = rewrite_next(nxt), None
    return resources


async def _qido(path: str, params: dict | None = None) -> list[dict]:
    key = _canon(path, params)
    return await _cached_json(DICOM_DIR, key, f"{DICOMWEB}{path}", DICOM_ACCEPT, params) or []


async def qido_studies(patient_id: str) -> list[dict]:  # DICOM PatientID (= Patient.identifier[0].value, e.g. TCGA-50-5072), NOT the FHIR id
    return await _qido("/studies", {"PatientID": patient_id, "limit": 200})


async def qido_series(study_uid: str) -> list[dict]:
    return await _qido(f"/studies/{study_uid}/series")


def _num(ds: dict, tag: str) -> int:
    try:
        return int(ds[tag]["Value"][0])
    except (KeyError, IndexError, TypeError, ValueError):
        return 0


async def qido_instances(study_uid: str, series_uid: str) -> list[dict]:
    items = await _qido(f"/studies/{study_uid}/series/{series_uid}/instances", {"limit": 5000})
    return sorted(items, key=lambda d: _num(d, "00200013"))  # InstanceNumber


async def rendered_image(study_uid: str, series_uid: str, sop_uid: str) -> tuple[bytes, str]:
    key = f"{study_uid}/{series_uid}/{sop_uid}"
    for ext, ct in (("png", "image/png"), ("jpg", "image/jpeg")):
        p = _path_for(IMG_DIR, key, ext)
        if p.exists():
            stats["cache_hits"] += 1
            return p.read_bytes(), ct
    url = f"{DICOMWEB}/studies/{study_uid}/series/{series_uid}/instances/{sop_uid}/frames/1/rendered"
    resp = await client.get(url, "image/jpeg")
    stats["network"] += 1
    if resp.status_code != 200:
        raise SiimError(f"HTTP {resp.status_code} for rendered image")
    ct = resp.headers.get("Content-Type", "image/png").split(";")[0].strip()
    ext = "jpg" if "jpeg" in ct else "png"
    IMG_DIR.mkdir(parents=True, exist_ok=True)
    _path_for(IMG_DIR, key, ext).write_bytes(resp.content)
    return resp.content, ct


def tag_value(ds: dict, tag: str):
    try:
        return ds[tag]["Value"][0]
    except (KeyError, IndexError):
        return None
