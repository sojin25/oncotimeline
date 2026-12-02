"""Pre-record the demo script's AI answers through the SAME code path as /api/chat and /api/focus, so they land in the
result cache (cost 0 and instant later) and in data/llm/recorded/ (source of the static recorded demo).

  uv run python -m app.prewarm --dry-run   # list requests, cached or not, estimated cost. No API calls.
  uv run python -m app.prewarm             # runs the uncached ones (spends money: ask the owner first)

Edit PLAN to change what is recorded. An item selector is {"label": "PET/CT", "nth": -1} = the newest imaging item with
that label (nth -2 = the one before)."""
import argparse
import asyncio
import sys
from typing import Any

from . import llm, notes, store
from .llm_models import ChatRequest, FocusRequest
from .models import TimelineItem

LATEST_PET = {"label": "PET/CT", "nth": -1}
PREV_PET = {"label": "PET/CT", "nth": -2}
PLAN: list[dict[str, Any]] = [
    {"patient": "siimandy", "kind": "summary"},
    {"patient": "siimjoe", "kind": "summary"},
    {"patient": "siimsally", "kind": "summary"},
    # demo step 3: the Summarize button with nothing selected, anchored on the latest PET/CT
    {"patient": "siimandy", "kind": "summarize", "anchor": LATEST_PET},
    {"patient": "siimandy", "kind": "message", "message": "How did the tumor respond between the two PET/CT scans?"},
    # demo step 5
    {"patient": "siimandy", "kind": "message", "message": "Compare the two PET/CT scans side by side"},
    # demo step 4 and 5: AI Focus
    {"patient": "siimandy", "kind": "focus", "target": {"kind": "item", "item": LATEST_PET}},
    {"patient": "siimandy", "kind": "focus", "target": {"kind": "compare", "items": [PREV_PET, LATEST_PET]}},
    # demo step 7
    {"patient": "siimjoe", "kind": "summarize", "anchor": {"label": "CT", "nth": -1}},
]
EST = {"summary": 0.03, "summarize": 0.06, "message": 0.02, "focus": 0.03}
EST_NOTE = notes.EST_USD_PER_NOTE
SUMMARIZE_MESSAGE = "Summarize"  # what the UI's button sends


def pick(items: list[TimelineItem], sel: dict) -> TimelineItem:
    xs = sorted((i for i in items if i.lane == "imaging" and i.label == sel["label"]), key=lambda i: (i.date, i.id))
    if len(xs) < abs(sel["nth"]):
        raise ValueError(f"no imaging item {sel} (found {len(xs)})")
    return xs[sel["nth"]]


def summarize_target(items: list[TimelineItem], anchor: TimelineItem) -> list[str]:
    """Mirror of the UI rule (summarizeTarget in frontend/src/store/useAppStore.ts), no selection, no range, all lanes
    visible: every item dated up to the anchor study."""
    return [i.id for i in items if i.date <= anchor.date]


def build(entry: dict, items: list[TimelineItem]) -> tuple[str, Any, str]:
    """-> (kind, request model, description)"""
    pid, kind = entry["patient"], entry["kind"]
    if kind == "focus":
        t = entry["target"]
        if t["kind"] == "item":
            tgt: dict = {"kind": "item", "itemId": pick(items, t["item"]).id}
        else:
            tgt = {"kind": "compare", "itemIds": [pick(items, s).id for s in t["items"]]}
        return "focus", FocusRequest.model_validate({"patientId": pid, "target": tgt}), f"focus {tgt}"
    body: dict[str, Any] = {"screen": "patient", "patientId": pid, "kind": kind, "message": entry.get("message", ""),
                            "history": [], "view": {}}
    desc = f"{kind}"
    if kind == "summarize":
        a = pick(items, entry["anchor"])
        body |= {"message": SUMMARIZE_MESSAGE, "anchorItemId": a.id, "summarizeItemIds": summarize_target(items, a)}
        desc += f" up to {a.label} {a.date} ({len(body['summarizeItemIds'])} items) anchor {a.id}"
    elif kind == "message":
        desc += f" {body['message']!r}"
    return kind, ChatRequest.model_validate(body), desc


async def main(dry: bool) -> int:
    total_est = total_cost = 0.0
    seen_notes: set[str] = set()
    try:
        for entry in PLAN:
            pid = entry["patient"]
            tl = await store.get_timeline(pid)
            if tl is None:
                print(f"SKIP {pid}: not in the local FHIR server")
                continue
            by_id = {i.id: i for i in tl.items}
            kind, req, desc = build(entry, tl.items)
            if kind == "focus":
                key = llm.focus_cache_key(req, by_id, llm.focus_flags(req, tl, by_id))
            else:
                key, _ = llm.chat_cache_key(req, by_id, llm.request_flags(req, tl, by_id))
            cached = llm.cache_get(key) is not None
            est = 0.0 if cached else EST[kind]
            if not cached and pid not in seen_notes:
                seen_notes.add(pid)
                est += len(notes.pending(tl)) * EST_NOTE
            if kind == "summarize" and llm.effective_count(req.summarize_item_ids, by_id) > llm.MAX_TARGETS:
                print(f"WARNING: the UI would refuse this one (> {llm.MAX_TARGETS} effective items)")
            total_est += est
            print(f"{'cached ' if cached else 'NEW    '} {pid:10s} {desc}  est ${est:.4f}")
            if dry:
                continue
            if kind == "focus":
                try:
                    r = await llm.focus(req)
                    total_cost += r.meta.cost_usd
                    print(f"   -> ok cost ${r.meta.cost_usd:.4f} cached={r.meta.cached}")
                except llm.LlmError as e:
                    print(f"   -> ERROR {e.status}: {e.message}")
            else:
                evs = [e async for e in llm.chat_events(req)]
                errs = [e["message"] for e in evs if e["type"] == "error"]
                m = next((e["meta"] for e in evs if e["type"] == "meta"), None)
                total_cost += m["costUsd"] if m else 0.0
                print(f"   -> {'ERROR ' + errs[0] if errs else 'ok'} cost ${m['costUsd'] if m else 0:.4f} cached={m and m['cached']}")
        print(f"\n{'estimated' if dry else 'actual'} total: ${(total_est if dry else total_cost):.4f}"
              + ("  (dry run: no API calls were made)" if dry else f"  (estimate was ${total_est:.4f})"))
        return 0
    finally:
        await store.aclose()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    sys.exit(asyncio.run(main(ap.parse_args().dry_run)))
