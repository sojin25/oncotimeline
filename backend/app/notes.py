"""Pre-structuring of clinic notes (DocumentReference) with Claude Haiku 5.5 (N-18 #2).
Each note becomes a small JSON, cached on disk forever (keyed by resource id + schema version)."""
import asyncio
import json
import logging
import re
from collections.abc import Awaitable, Callable
from typing import Any

from . import llm_cost, store
from .models import PatientTimeline, TimelineItem
from .timeline import EMPTY_MARKS, doc_text

log = logging.getLogger("llm")
SCHEMA_VERSION = 1
MAX_UNPROCESSED = 60
CONCURRENCY = 4
SYNTHEA_NOTES = 30
BODY_CHARS = 8000
EST_USD_PER_NOTE = 0.0002  # measured 2026-12-01 on Alfonso's notes

SYSTEM = ("Extract the clinically relevant facts of ONE clinic note into the JSON schema. Use short phrases, English. "
          "Only what the note says. Medications and lab values are stored elsewhere: do NOT list them. Omit history already "
          "listed as chronic, social-history boilerplate, demographics and routine screening. newProblems = conditions first "
          "diagnosed at this visit (max 3); assessment = one short sentence; plan = max 3 short items.")

_STR = {"type": "string"}
SCHEMA = {"type": "object", "additionalProperties": False, "required": ["visitReason", "newProblems", "assessment", "plan"],
          "properties": {"visitReason": _STR, "newProblems": {"type": "array", "items": _STR},
                         "assessment": _STR, "plan": {"type": "array", "items": _STR}}}

Call = Callable[..., Awaitable[tuple[Any, float]]]


class TooManyNotes(Exception):
    def __init__(self, n: int):
        super().__init__(n)
        self.n = n


def note_items(tl: PatientTimeline) -> list[TimelineItem]:
    """The clinic notes that go into the record block."""
    notes = [i for i in tl.items if i.lane == "encounter" and i.has_report_text and i.id.startswith("DocumentReference/")]
    if tl.patient.source == "synthea":
        notes = sorted(notes, key=lambda i: i.date, reverse=True)[:SYNTHEA_NOTES]
    else:
        notes = notes[:80]
    return sorted(notes, key=lambda i: i.date)


def _file(item_id: str):
    return llm_cost.DATA / "notes" / f"{item_id.replace('/', '_')}.v{SCHEMA_VERSION}.json"


def load(item_id: str) -> dict | None:
    try:
        d = json.loads(_file(item_id).read_text())
        return d if isinstance(d, dict) else None
    except (OSError, ValueError):
        return None


def _save(item_id: str, facts: dict) -> None:
    f = _file(item_id)
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps(facts, ensure_ascii=False))
    tmp.replace(f)


def _s(v: Any, n: int = 300) -> str:
    return re.sub(r"\[\[|\]\]", "", str(v or "")).strip()[:n]


def normalize(raw: Any) -> dict | None:
    if not isinstance(raw, dict):
        return None
    lst = lambda k: [_s(x, 200) for x in (raw.get(k) or []) if _s(x, 200)][:3]  # noqa: E731
    return {"visitReason": _s(raw.get("visitReason")), "newProblems": lst("newProblems"),
            "assessment": _s(raw.get("assessment")), "plan": lst("plan")}


def line(f: dict) -> str:
    bits = [f.get("visitReason") or "", f.get("assessment") or ""]
    if f.get("newProblems"):
        bits.append("new: " + "; ".join(f["newProblems"]))
    if f.get("plan"):
        bits.append("plan: " + "; ".join(f["plan"]))
    return " · ".join(b for b in bits if b)


def pending(tl: PatientTimeline) -> list[TimelineItem]:
    return [i for i in note_items(tl) if load(i.id) is None]


async def _one(item: TimelineItem, call: Call, pid: str, sem: asyncio.Semaphore) -> float:
    async with sem:
        rtype, _, rid = item.id.partition("/")
        res = await store.fhir_read(rtype, rid)
        body = doc_text(res)[:BODY_CHARS] if res else ""
        if not body or body in EMPTY_MARKS:
            return 0.0
        resp, cost = await call(pid, SYSTEM, [{"role": "user", "content": f"Clinic note ({item.date}):\n{body}"}],
                                max_tokens=700, effort="low", schema=SCHEMA, model=llm_cost.note_model_name(), haiku=True)
        text = "".join(b.text for b in resp.content if getattr(b, "type", "") == "text")
        try:
            facts = normalize(json.loads(text))
        except ValueError:
            facts = None
        if facts:
            _save(item.id, facts)
        return cost


async def ensure_structured(tl: PatientTimeline, call: Call, *, limit: int | None = MAX_UNPROCESSED) -> tuple[dict[str, dict], float]:
    """Structure the not-yet-processed notes (concurrency 4). Returns (facts by item id, Haiku cost).
    Raises TooManyNotes if more than `limit` are unprocessed. A failed single note is skipped (and retried next time);
    budget / not-configured errors (LlmError from `call`) propagate."""
    todo = pending(tl)
    if limit is not None and len(todo) > limit:
        raise TooManyNotes(len(todo))
    cost = 0.0
    if todo:
        sem = asyncio.Semaphore(CONCURRENCY)
        results = await asyncio.gather(*[_one(i, call, tl.patient.id, sem) for i in todo], return_exceptions=True)
        errs = [r for r in results if isinstance(r, BaseException)]
        cost = sum(r for r in results if isinstance(r, float))
        if errs and all(e.__class__.__name__ == "LlmError" for e in errs) and len(errs) == len(todo):
            raise errs[0]  # nothing worked: surface the (budget / config / API) error
        for e in errs:
            log.warning("note structuring failed: %s", type(e).__name__)
    facts = {}
    for i in note_items(tl):
        f = load(i.id)
        if f:
            facts[i.id] = f
    return facts, cost
