"""Keys and recording files for the static recorded demo (records/contracts/recorded-demo.md).
The key rule is shared by the server (which records each cacheable answer), the exporter and the web app."""
import hashlib
import json
from typing import Any

from . import llm_cost


def _h(obj: Any) -> str:
    s = json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(s.encode()).hexdigest()[:16]


def chat_key(patient_id: str, kind: str, message: str, targets: list[str] | None, anchor: str | None) -> str:
    return _h({"patientId": patient_id, "kind": kind, "message": (message or "").strip().lower(),
               "targets": sorted(targets or []), "anchor": anchor or None})


def search_key(message: str) -> str:
    """Cross-patient search: sha256 of the trimmed, lower-cased message (first 16 hex chars)."""
    return hashlib.sha256((message or "").strip().lower().encode()).hexdigest()[:16]


def focus_target(t: dict) -> dict:
    """Canonical FocusTarget (camelCase wire shape); compare ids sorted."""
    if t["kind"] == "item":
        return {"kind": "item", "itemId": t["itemId"]}
    if t["kind"] == "compare":
        return {"kind": "compare", "itemIds": sorted(t["itemIds"])}
    return {"kind": "range", "from": t["from"], "to": t["to"]}


def focus_key(patient_id: str, target: dict) -> str:
    return _h({"patientId": patient_id, "target": focus_target(target)})


def _dir(kind: str):
    return llm_cost.DATA / "recorded" / kind


def save(kind: str, key: str, payload: dict) -> None:
    d = _dir(kind)
    d.mkdir(parents=True, exist_ok=True)
    f = d / f"{key}.json"
    if f.exists():
        return
    tmp = d / f"{key}.tmp"
    tmp.write_text(json.dumps(payload, ensure_ascii=False))
    tmp.replace(f)


def load_all(kind: str) -> dict[str, dict]:
    out = {}
    for f in sorted(_dir(kind).glob("*.json")):
        try:
            out[f.stem] = json.loads(f.read_text())
        except (OSError, ValueError):
            continue
    return out


def rules_key(message: str) -> str:
    """Rule proposals: same construction as the cross-patient search key."""
    return search_key(message)
