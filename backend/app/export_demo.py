"""Write the static recorded demo (records/contracts/recorded-demo.md) from the local caches. No AI calls.

  uv run python -m app.export_demo <outdir> [--patients siimandy,siimjoe,siimsally] [--slices 40]"""
import argparse
import asyncio
import datetime
import json
import re
import sys
from pathlib import Path

from . import demokey, llm, llm_cost, rules, store
from .main import text as text_route
from .siim import ROOT

DEMO_PATIENTS = ["siimandy", "siimjoe", "siimsally"]
REPLAY_MESSAGE = "This public demo replays answers recorded earlier. Run the app locally for live AI."


def window(n: int, slices: int) -> tuple[int, int]:
    """(first source index, count): up to `slices` consecutive slices around the middle."""
    count = min(n, slices)
    return max(0, n // 2 - count // 2), count


def _w(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False))


def _meta(pid: str, label: str | None) -> dict:
    m = llm_cost.meta(pid, 0.0, True).model_dump(by_alias=True)
    m |= {"costUsd": 0.0, "cached": True, "patientSpentUsd": 0.0, "totalSpentUsd": 0.0}
    if label:
        m["modelLabel"] = label
    return m


async def export(outdir: Path, patient_ids: list[str], slices: int = 40) -> dict:
    root = outdir / "demo-data"
    stats = {"patients": 0, "timelines": 0, "texts": 0, "series": 0, "images": 0, "chat": 0, "focus": 0, "search": 0, "rules": 0}
    allp = {p.id: p for p in await store.list_patients()}
    chosen = [pid for pid in patient_ids if pid in allp]
    missing = [pid for pid in patient_ids if pid not in allp]
    if missing:
        print(f"warning: not in the local FHIR server, skipped: {', '.join(missing)}")
    _w(root / "patients.json", [allp[p].model_dump(by_alias=True) for p in chosen])
    stats["patients"] = len(chosen)
    recorded_chat = demokey.load_all("chat")
    recorded_focus = demokey.load_all("focus")
    label_of: dict[str, str] = {}
    man_chat: dict[str, str] = {}
    man_focus: dict[str, str] = {}
    done_studies: set[str] = set()
    for pid in chosen:
        tl = await store.get_timeline(pid)
        if tl is None:
            continue
        _w(root / "timeline" / f"{pid}.json", tl.model_dump(by_alias=True))
        stats["timelines"] += 1
        for it in tl.items:
            rtype, _, rid = it.id.partition("/")
            if rtype in ("DiagnosticReport", "DocumentReference"):
                try:
                    rep = await text_route(rtype, rid)
                except Exception:  # noqa: BLE001 - a missing text must not stop the export
                    continue
                _w(root / "text" / f"{rtype}__{rid}.json", rep.model_dump(by_alias=True))
                stats["texts"] += 1
        for it in tl.items:
            uid = it.study_uid
            if not uid or uid in done_studies:
                continue
            done_studies.add(uid)
            series = await store.orthanc_series(uid)
            if not series:
                continue
            out = []
            for s in series:
                d = s.model_dump(by_alias=True)
                if s.viewable and s.instance_count:
                    first, count = window(s.instance_count, slices)
                    got = 0
                    for k in range(count):
                        data = await store.rendered_jpeg(uid, s.series_uid, first + k)
                        if data is None:
                            break
                        f = root / "images" / uid / s.series_uid / f"{got}.jpg"
                        f.parent.mkdir(parents=True, exist_ok=True)
                        f.write_bytes(data)
                        got += 1
                    stats["images"] += got
                    d["instanceCount"] = got
                out.append(d)
            _w(root / "series" / f"{uid}.json", out)
            stats["series"] += 1
        # AI answers recorded earlier
        for k, r in recorded_chat.items():
            if r.get("patientId") == pid:
                label = r.get("modelLabel")
                label_of[pid] = label or label_of.get(pid, "")
                evs = llm._emit(r["events"]) + [{"type": "meta", "meta": _meta(pid, label)}, {"type": "done"}]
                _w(root / "llm" / "chat" / f"{k}.json", evs)
                man_chat[k] = f"{r['kind']} {pid}: {r.get('message') or ''}".strip()
                stats["chat"] += 1
        for k, r in recorded_focus.items():
            if r.get("patientId") == pid:
                resp = r["response"]
                resp["meta"] = _meta(pid, label_of.get(pid))
                _w(root / "llm" / "focus" / f"{k}.json", resp)
                man_focus[k] = f"focus {pid}: {json.dumps(r['target'], sort_keys=True)}"
                stats["focus"] += 1
        _w(root / "llm" / "status" / f"{pid}.json", _meta(pid, label_of.get(pid)))
    man_search: dict[str, str] = {}
    for k, r in demokey.load_all("search").items():  # cross-patient search: not tied to one patient
        resp = r["response"]
        resp["meta"] = _meta("", r.get("modelLabel"))
        _w(root / "llm" / "search" / f"{k}.json", resp)
        man_search[k] = f"search: {r.get('message') or ''}"
        stats["search"] += 1
    # reading rules: GET /api/rules shape (read-only), and the recorded proposals
    _w(root / "rules.json", {"rules": [r.model_dump(by_alias=True) for r in rules.all_rules()], "canEdit": False})
    man_rules: dict[str, str] = {}
    for k, r in demokey.load_all("rules").items():
        resp = r["response"]
        resp["meta"] = _meta("", r.get("modelLabel"))
        _w(root / "llm" / "rules" / f"{k}.json", resp)
        man_rules[k] = f"rule: {r.get('message') or ''}"
        stats["rules"] += 1
    _w(root / "manifest.json", {"generatedAt": datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds"),
                                "model": llm_cost.model_name(), "patients": chosen, "chat": man_chat, "focus": man_focus,
                                "search": man_search, "rules": man_rules})
    return stats


def secret_values() -> list[str]:
    """Values from .env that must never appear in the export (keys and similar)."""
    vals = []
    try:
        for line in (ROOT / ".env").read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                v = line.split("=", 1)[1].strip().strip("'\"")
                if len(v) >= 8:
                    vals.append(v)
    except OSError:
        pass
    return vals


def scan(outdir: Path, secrets: list[str]) -> tuple[int, int, list[str]]:
    """(file count, total bytes, problems). Looks for any .env value and 'sk-ant' in every file."""
    needles = [s.encode() for s in secrets] + [b"sk-ant"]
    n = size = 0
    bad: list[str] = []
    for f in sorted((outdir / "demo-data").rglob("*")):
        if f.is_file():
            data = f.read_bytes()
            n += 1
            size += len(data)
            if any(x in data for x in needles):
                bad.append(str(f))
    return n, size, bad


async def main(outdir: Path, patients: list[str], slices: int) -> int:
    try:
        stats = await export(outdir, patients, slices)
    finally:
        await store.aclose()
    n, size, bad = scan(outdir, secret_values())
    print(stats)
    print(f"{n} files, {size / 1e6:.1f} MB in {outdir / 'demo-data'}")
    if bad:
        print("SECRET FOUND in:", *bad, sep="\n  ")
        return 2
    print(f"scan ok: no .env value and no 'sk-ant' in {n} files")
    return 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("outdir", type=Path)
    ap.add_argument("--patients", default=",".join(DEMO_PATIENTS))
    ap.add_argument("--slices", type=int, default=40)
    a = ap.parse_args()
    sys.exit(asyncio.run(main(a.outdir, [p for p in re.split(r"[,\s]+", a.patients) if p], a.slices)))
