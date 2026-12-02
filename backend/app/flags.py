"""Rule engine for "check before reading" flags: things in the record that can confound a study.
Pure functions over timeline items. No I/O, no LLM. Rules come from rules.py (records/contracts/rules.md)."""
import datetime
import functools
import re

from .models import ReadingFlag, Rule, TimelineItem

# Which timeline imaging items a rule's `appliesTo` value selects. The one table for this (item.label is set in timeline.py).
SCAN_TYPES = {
    "PET": lambda it: it.label.startswith("PET"),       # PET and PET/CT
    "CT": lambda it: it.label == "CT",                   # a CT study; PET/CT counts as PET, not CT
    "MRI": lambda it: it.label == "MRI",
    "Mammogram": lambda it: it.label == "Mammogram",
    "Bone scan": lambda it: it.label == "Bone scan",
    "Any": lambda it: True,
}
BIOPSY_RE = re.compile(r"biops", re.I)

Hit = tuple[int, TimelineItem]


def _d(s: str | None) -> datetime.date | None:
    try:
        return datetime.date.fromisoformat(s[:10]) if s else None
    except ValueError:
        return None


@functools.lru_cache(maxsize=256)
def _name_re(names: tuple[str, ...]) -> re.Pattern | None:
    """Names match at the start of a word (not anywhere inside it): 'carbo' matches 'Carboplatin', 'platin' does not."""
    if not names:
        return None
    return re.compile(r"(?<![a-z0-9])(?:" + "|".join(re.escape(n) for n in names) + ")", re.I)


def applies(rule: Rule, it: TimelineItem) -> bool:
    return it.lane == "imaging" and _d(it.date) is not None and any(SCAN_TYPES[t](it) for t in rule.applies_to)


def scan_items(rule: Rule, items: list[TimelineItem]) -> list[TimelineItem]:
    return [i for i in items if applies(rule, i)]


def _threshold_ok(rule: Rule, it: TimelineItem) -> bool:
    if it.value is None:
        return False
    t = rule.threshold
    if t is None:
        return True
    if (it.unit or "").lower().replace(" ", "") != t.unit.lower().replace(" ", ""):
        return False  # a value in another unit is not compared
    return {">=": it.value >= t.value, ">": it.value > t.value, "<=": it.value <= t.value, "<": it.value < t.value}[t.op]


def _candidates(rule: Rule, items: list[TimelineItem]) -> list[TimelineItem]:
    rx = _name_re(tuple(rule.names))
    ex = _name_re(tuple(rule.exclude_words))
    out = []
    for it in items:
        text = f"{it.label} {it.title}"
        if ex is not None and ex.search(text):  # e.g. a topical or inhaled form of a drug
            continue
        if rule.look_for == "pathology":
            if it.lane != "pathology" or not (rx.search(text) if rx else (it.label == "Biopsy" or BIOPSY_RE.search(it.title))):
                continue
        elif it.lane != rule.look_for or rx is None or not rx.search(text):
            continue
        if rule.look_for == "lab" and not _threshold_ok(rule, it):
            continue
        out.append(it)
    return out


def _days(rule: Rule, it: TimelineItem, scan_day: datetime.date) -> int | None:
    start = _d(it.date)
    if start is None:
        return None
    end = _d(it.end_date) or start
    if rule.timing == "around":
        d = abs((start - scan_day).days)
    elif start > scan_day:  # started after the scan: not a cause
        return None
    elif rule.timing == "started_before":
        d = (scan_day - start).days
    else:  # ended_before; a period that spans the scan day counts as 0
        d = 0 if end >= scan_day else (scan_day - end).days
    return d if d <= rule.window_days else None


def _fill(tpl: str, days: int, date: str, names: str, value: str, unit: str) -> str:
    for k, v in (("{days}", str(days)), ("{date}", date), ("{names}", names), ("{value}", value), ("{unit}", unit)):
        tpl = tpl.replace(k, v)
    return re.sub(r"\b1 days\b", "1 day", tpl)


def run_rule(rule: Rule, scan: TimelineItem, items: list[TimelineItem]) -> ReadingFlag | None:
    sd = _d(scan.date)
    if sd is None:
        return None
    hits: list[Hit] = []
    for it in _candidates(rule, items):
        d = _days(rule, it, sd)
        if d is not None:
            hits.append((d, it))
    if not hits:
        return None
    days, near = min(hits, key=lambda h: (h[0], h[1].id))
    ongoing = [h for h in hits if rule.timing == "ended_before" and _d(h[1].date) <= sd < (_d(h[1].end_date) or sd)]
    if ongoing:  # a period that includes the scan day: it did not "end before" the scan
        return _ongoing_flag(rule, scan, sd, ongoing)
    names: list[str] = []
    for _, it in hits:
        n = re.sub(r"\s*\(\d+ orders\)$", "", it.label).strip()
        n = n[:1].upper() + n[1:]
        if n not in names:
            names.append(n)
    date = ((near.end_date or near.date) if rule.timing == "ended_before" else near.date)[:10]
    value = f"{near.value:g}" if near.value is not None else ""
    unit = near.unit or ""
    ids: list[str] = []
    for _, it in hits:
        if it.id not in ids:
            ids.append(it.id)
    return ReadingFlag(id=f"{scan.id}:{rule.id}", item_id=scan.id, kind=rule.id, days=days, source_ids=ids,
                       title=_fill(rule.title, days, date, ", ".join(names), value, unit),
                       detail=_fill(rule.why, days, date, ", ".join(names), value, unit))


def _ongoing_flag(rule: Rule, scan: TimelineItem, sd: datetime.date, hits: list[Hit]) -> ReadingFlag:
    names: list[str] = []
    for _, it in hits:
        n = re.sub(r"\s*\(\d+ orders\)$", "", it.label).strip()
        n = n[:1].upper() + n[1:]
        if n not in names:
            names.append(n)
    joined, date = ", ".join(names), sd.isoformat()
    title_t = rule.title_ongoing or "{names} ongoing on the day of this scan"
    # default wording: the rule's own text with "ended" turned into "ongoing"
    why_t = rule.why_ongoing or re.sub(r"\bended\b", "ongoing on", re.sub(r"\bended\s+\{date\}", "ongoing on {date}", rule.why))
    ids = list(dict.fromkeys(it.id for _, it in hits))
    return ReadingFlag(id=f"{scan.id}:{rule.id}", item_id=scan.id, kind=rule.id, days=0, source_ids=ids,
                       title=_fill(title_t, 0, date, joined, "", ""), detail=_fill(why_t, 0, date, joined, "", ""))


def compute_flags(items: list[TimelineItem], rules: list[Rule] | None = None) -> list[ReadingFlag]:
    """Flags for every scan the (enabled) rules apply to. Rules default to the saved set."""
    if rules is None:
        from . import rules as rules_mod  # late import: rules.py needs this module
        rules = rules_mod.enabled_rules()
    out: list[ReadingFlag] = []
    for scan in items:  # a scan's flags stay together: scans in timeline order, rules in list order
        for rule in rules:
            if rule.enabled and applies(rule, scan):
                f = run_rule(rule, scan, items)
                if f:
                    out.append(f)
    return out
