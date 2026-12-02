"""Client for the LOCAL HAPI FHIR and Orthanc servers (no SIIM key is ever sent here)."""
import os
from urllib.parse import urlparse

import httpx

from . import siim  # noqa: F401  (loads repo-root .env)

FHIR_BASE = os.environ.get("FHIR_BASE", "http://localhost:8090/fhir").rstrip("/")
DICOMWEB_BASE = os.environ.get("DICOMWEB_BASE", "http://localhost:8042/dicom-web").rstrip("/")
ORTHANC_BASE = DICOMWEB_BASE.rsplit("/dicom-web", 1)[0]

LOCAL_HOSTNAMES = {"localhost", "127.0.0.1", "localhost-fhir", "localhost-dicom"}   # the last two: docker-compose aliases
for _u in (FHIR_BASE, DICOMWEB_BASE):
    _p = urlparse(_u)
    assert _p.scheme == "http" and _p.hostname in LOCAL_HOSTNAMES, "local servers only"

_client = httpx.AsyncClient(timeout=httpx.Timeout(600, connect=10))


def _clean(res: dict) -> dict:
    res = dict(res)
    meta = dict(res.get("meta") or {})
    for k in ("versionId", "lastUpdated", "source"):
        meta.pop(k, None)
    if meta:
        res["meta"] = meta
    else:
        res.pop("meta", None)
    return res


async def fhir_put_many(resources: list[dict], chunk: int = 100) -> int:
    """Idempotent: one transaction per chunk, each entry a PUT <Type>/<id>."""
    n = 0
    for i in range(0, len(resources), chunk):
        entries = []
        for r in resources[i:i + chunk]:
            r = _clean(r)
            entries.append({"resource": r, "request": {"method": "PUT", "url": f"{r['resourceType']}/{r['id']}"}})
        bundle = {"resourceType": "Bundle", "type": "transaction", "entry": entries}
        resp = await _client.post(FHIR_BASE, json=bundle, headers={"Content-Type": "application/fhir+json"})
        if resp.status_code >= 300:
            raise RuntimeError(f"HAPI transaction failed: HTTP {resp.status_code} {resp.text[:400]}")
        n += len(entries)
    return n


async def fhir_post_transaction(bundle: dict) -> int:
    resp = await _client.post(FHIR_BASE, json=bundle, headers={"Content-Type": "application/fhir+json"})
    if resp.status_code >= 300:
        raise RuntimeError(f"HAPI transaction failed: HTTP {resp.status_code} {resp.text[:400]}")
    return len(bundle.get("entry", []))


async def fhir_total(path: str) -> int:
    sep = "&" if "?" in path else "?"
    resp = await _client.get(f"{FHIR_BASE}/{path}{sep}_summary=count", headers={"Accept": "application/fhir+json"})
    resp.raise_for_status()
    return resp.json()["total"]


async def orthanc_post_instance(data: bytes) -> str:
    resp = await _client.post(f"{ORTHANC_BASE}/instances", content=data, headers={"Content-Type": "application/dicom"})
    if resp.status_code >= 300:
        raise RuntimeError(f"Orthanc POST /instances failed: HTTP {resp.status_code} {resp.text[:200]}")
    return resp.json().get("Status", "?")


async def aclose() -> None:
    await _client.aclose()
