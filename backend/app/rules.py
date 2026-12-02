"""Reading rules: the built-in set (rules_default.json) plus what a person added or switched off (data/rules.json).
Records/contracts/rules.md. No AI here; the AI only drafts a rule (rules_ai.py) and a person saves it."""
import asyncio
import datetime
import json
import os
import re
from pathlib import Path

from . import store
from .flags import run_rule, scan_items
from .models import Rule
from .llm_models import RuleHit, RuleTest
from .siim import ROOT

DEFAULT_FILE = Path(__file__).with_name("rules_default.json")
USER_FILE = ROOT / "data" / "rules.json"   # {"custom": [Rule...], "builtinEnabled": {"<id>": bool}}
MAX_HITS = 50
TEST_CONCURRENCY = 4


class RuleError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


_default_cache: list[Rule] | None = None
_user_cache: tuple[int, str, dict] | None = None   # (mtime_ns, path, parsed) so a changed file is re-read


def _defaults() -> list[Rule]:
    global _default_cache
    if _default_cache is None:
        _default_cache = [Rule.model_validate({**r, "builtin": True}) for r in json.loads(DEFAULT_FILE.read_text())]
    return _default_cache


def _user() -> dict:
    global _user_cache
    try:
        m = USER_FILE.stat().st_mtime_ns
    except OSError:
        return {"custom": [], "builtinEnabled": {}}
    if _user_cache is None or _user_cache[0] != m or _user_cache[1] != str(USER_FILE):
        try:
            d = json.loads(USER_FILE.read_text())
        except (OSError, ValueError):
            d = {}
        d = d if isinstance(d, dict) else {}
        _user_cache = (m, str(USER_FILE), {"custom": d.get("custom") or [], "builtinEnabled": d.get("builtinEnabled") or {}})
    return _user_cache[2]


def _save(custom: list[Rule], builtin_enabled: dict[str, bool]) -> None:
    global _user_cache
    USER_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = USER_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps({"custom": [r.model_dump(by_alias=True) for r in custom],
                               "builtinEnabled": builtin_enabled}, indent=1, ensure_ascii=False))
    os.replace(tmp, USER_FILE)
    _user_cache = None


def _custom() -> list[Rule]:
    out = []
    for r in _user()["custom"]:
        try:
            out.append(Rule.model_validate({**r, "builtin": False}))
        except ValueError:
            continue  # a hand-edited bad rule is skipped, never crashes the timeline
    return out


def all_rules() -> list[Rule]:
    over = _user()["builtinEnabled"]
    base = [r.model_copy(update={"enabled": bool(over.get(r.id, r.enabled))}) for r in _defaults()]
    return base + _custom()


def enabled_rules() -> list[Rule]:
    return [r for r in all_rules() if r.enabled]


def today() -> str:
    return datetime.date.today().isoformat()


def unique_id(base: str, taken: set[str] | None = None) -> str:
    """base, or base-2, base-3 ... (kept within 40 characters)."""
    taken = taken if taken is not None else {r.id for r in all_rules()}
    base = re.sub(r"[^a-z0-9-]+", "-", base.lower()).strip("-")[:40] or "rule"
    base = base if len(base) >= 3 else (base + "-rule")[:40]
    if base not in taken:
        return base
    for n in range(2, 1000):
        suffix = f"-{n}"
        cand = base[:40 - len(suffix)].rstrip("-") + suffix
        if cand not in taken:
            return cand
    raise RuleError(422, "Could not find a free rule id.")


def add_rule(rule: Rule) -> Rule:
    """Save a rule a person added. builtin is forced false; an id that already exists is refused."""
    if rule.id in {r.id for r in all_rules()}:
        raise RuleError(409, f"A rule with the id '{rule.id}' already exists.")
    saved = rule.model_copy(update={"builtin": False, "created_by": rule.created_by if rule.created_by in ("chat", "user") else "user",
                                    "created_at": rule.created_at or today()})
    _save(_custom() + [saved], dict(_user()["builtinEnabled"]))
    return saved


def set_enabled(rule_id: str, enabled: bool) -> Rule:
    rule = next((r for r in all_rules() if r.id == rule_id), None)
    if rule is None:
        raise RuleError(404, "Rule not found.")
    custom, over = _custom(), dict(_user()["builtinEnabled"])
    if rule.builtin:
        over[rule_id] = enabled
    else:
        custom = [r.model_copy(update={"enabled": enabled}) if r.id == rule_id else r for r in custom]
    _save(custom, over)
    return rule.model_copy(update={"enabled": enabled})


def delete_rule(rule_id: str) -> None:
    rule = next((r for r in all_rules() if r.id == rule_id), None)
    if rule is None:
        raise RuleError(404, "Rule not found.")
    if rule.builtin:
        raise RuleError(400, "Built-in rules cannot be deleted. Switch them off instead.")
    _save([r for r in _custom() if r.id != rule_id], dict(_user()["builtinEnabled"]))


# ---------- try a rule on every patient (no AI, no SIIM: cached timelines only) ----------
async def run_test(rule: Rule) -> RuleTest:
    patients = await store.list_patients()
    sem = asyncio.Semaphore(TEST_CONCURRENCY)

    async def one(pid: str):
        async with sem:
            return pid, await store.get_timeline(pid)

    loaded = await asyncio.gather(*[one(p.id) for p in patients])
    names = {p.id: p.name for p in patients}
    checked = scans = n_hits = 0
    hits: list[RuleHit] = []
    hit_patients: set[str] = set()
    for pid, tl in loaded:
        if tl is None:
            continue
        checked += 1
        for scan in scan_items(rule, tl.items):
            scans += 1
            f = run_rule(rule, scan, tl.items)
            if f is None:
                continue
            n_hits += 1
            hit_patients.add(pid)
            if len(hits) < MAX_HITS:
                hits.append(RuleHit(patient_id=pid, patient_name=names.get(pid, pid), item_id=scan.id,
                                    scan_label=f"{scan.label} {scan.date}", title=f.title, days=f.days, source_ids=f.source_ids))
    return RuleTest(patients_checked=checked, scans_checked=scans, hits=hits, hit_count=n_hits,
                    patients_hit=len(hit_patients), truncated=n_hits > MAX_HITS)
