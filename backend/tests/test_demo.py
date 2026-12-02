"""Recorded demo: key rule, recording through the real chat path, and the export layout (fake store, fake Claude)."""
import asyncio
import hashlib
import json

import pytest

from app import demokey, export_demo, llm, llm_cost, prewarm, store
from app.models import PatientTimeline, Series
from tests.test_llm import PID, SUMM, TL, Fake, item, run_chat, text_resp  # noqa: F401  (fixtures: autouse env)
from tests.test_llm import env  # noqa: F401


def test_chat_key_rule_is_stable_and_ordered():
    k = demokey.chat_key("p", "summarize", "  Summarize ", ["b", "a"], "x")
    assert k == demokey.chat_key("p", "summarize", "summarize", ["a", "b"], "x")
    raw = '{"anchor":"x","kind":"summarize","message":"summarize","patientId":"p","targets":["a","b"]}'
    assert k == hashlib.sha256(raw.encode()).hexdigest()[:16] and len(k) == 16
    assert demokey.chat_key("p", "summary", "", None, None) == demokey.chat_key("p", "summary", "", [], "")
    assert demokey.chat_key("p", "message", "Q", [], None) != demokey.chat_key("q", "message", "Q", [], None)


def test_focus_key_rule():
    a = demokey.focus_key("p", {"kind": "compare", "itemIds": ["b", "a"]})
    assert a == demokey.focus_key("p", {"kind": "compare", "itemIds": ["a", "b"]})
    raw = '{"patientId":"p","target":{"itemIds":["a","b"],"kind":"compare"}}'
    assert a == hashlib.sha256(raw.encode()).hexdigest()[:16]
    raw = '{"patientId":"p","target":{"from":"2000-01-01","kind":"range","to":"2000-02-01"}}'
    assert demokey.focus_key("p", {"kind": "range", "from": "2000-01-01", "to": "2000-02-01"}) == \
        hashlib.sha256(raw.encode()).hexdigest()[:16]


def test_window_around_middle():
    assert export_demo.window(100, 40) == (30, 40)
    assert export_demo.window(10, 40) == (0, 10)
    assert export_demo.window(41, 40) == (0, 40)


def test_prewarm_selectors_and_target_rule():
    its = [item("ImagingStudy/p1", date="2000-01-01", label="PET/CT"), item("ImagingStudy/c", date="2000-02-01", label="CT"),
           item("ImagingStudy/p2", date="2000-03-01", label="PET/CT"), item("Observation/l", lane="lab", date="2000-03-02"),
           item("Observation/e", lane="lab", date="2000-02-15")]
    assert prewarm.pick(its, prewarm.LATEST_PET).id == "ImagingStudy/p2"
    assert prewarm.pick(its, prewarm.PREV_PET).id == "ImagingStudy/p1"
    kind, req, _ = prewarm.build({"patient": PID, "kind": "summarize", "anchor": prewarm.LATEST_PET}, its)
    assert req.anchor_item_id == "ImagingStudy/p2" and req.message == "Summarize"
    assert sorted(req.summarize_item_ids) == sorted(["ImagingStudy/p1", "ImagingStudy/c", "ImagingStudy/p2", "Observation/e"])


def test_recorded_through_chat_path_and_export_layout(tmp_path, monkeypatch):
    # a patient with a viewable study
    tl = PatientTimeline(patient=SUMM, items=[
        i.model_copy(update={"study_uid": "1.2.3", "viewable": True}) if i.id == "ImagingStudy/a" else i for i in TL.items])
    series = [Series(series_uid="9.9", modality="CT", description="d", instance_count=100, viewable=True),
              Series(series_uid="9.8", modality="SR", description="r", instance_count=3, viewable=False)]

    async def get_timeline(pid):
        return tl if pid == PID else None

    async def list_patients():
        return [SUMM]

    async def fhir_read(rtype, rid):
        return {"id": rid, "subject": {"reference": f"Patient/{PID}"}, "conclusion": "Impression: mass.",
                "effectiveDateTime": "2000-01-02"}

    async def orthanc_series(uid):
        return series if uid == "1.2.3" else None

    async def rendered_jpeg(uid, sid, idx):
        return b"\xff\xd8JPEG" + str(idx).encode()
    for n, f in [("get_timeline", get_timeline), ("list_patients", list_patients), ("fhir_read", fhir_read),
                 ("orthanc_series", orthanc_series), ("rendered_jpeg", rendered_jpeg)]:
        monkeypatch.setattr(store, n, f)
    llm.set_client(Fake(text_resp("Scan one. [[ImagingStudy/a]]"), text_resp("Answer [[ImagingStudy/b]]."),
                        text_resp(json.dumps({"what": "w", "related": [], "sections": [
                            {"heading": "What to look for", "points": [{"text": "p", "citeIds": ["ImagingStudy/a"]}]}]}))))
    run_chat(kind="summary", message="")
    run_chat(message="How did it go?")
    from app.llm_models import FocusRequest
    asyncio.run(llm.focus(FocusRequest.model_validate({"patientId": PID, "target": {"kind": "item", "itemId": "ImagingStudy/a"}})))
    # a follow-up (history has a user turn) is not recorded
    assert len(demokey.load_all("chat")) == 2 and len(demokey.load_all("focus")) == 1

    out = tmp_path / "out"
    stats = asyncio.run(export_demo.export(out, [PID, "nobody"], 40))
    root = out / "demo-data"
    assert stats == {"patients": 1, "timelines": 1, "texts": 1, "series": 1, "images": 40, "chat": 2, "focus": 1, "search": 0, "rules": 0}
    assert json.loads((root / "patients.json").read_text())[0]["id"] == PID
    assert json.loads((root / "timeline" / f"{PID}.json").read_text())["patient"]["id"] == PID
    assert json.loads((root / "text" / "DiagnosticReport__r.json").read_text())["text"] == "Impression: mass."
    ser = json.loads((root / "series" / "1.2.3.json").read_text())
    assert [s["instanceCount"] for s in ser] == [40, 3]
    imgs = sorted((root / "images" / "1.2.3" / "9.9").glob("*.jpg"), key=lambda p: int(p.stem))
    assert [p.stem for p in imgs] == [str(i) for i in range(40)] and imgs[0].read_bytes().endswith(b"30")
    assert not (root / "images" / "1.2.3" / "9.8").exists()
    k = demokey.chat_key(PID, "summary", "", [], None)
    evs = json.loads((root / "llm" / "chat" / f"{k}.json").read_text())
    assert evs[-1] == {"type": "done"} and evs[-2]["type"] == "meta" and evs[-2]["meta"]["cached"] is True
    assert evs[-2]["meta"]["costUsd"] == 0 and "".join(e.get("delta", "") for e in evs).startswith("Scan one.")
    fk = demokey.focus_key(PID, {"kind": "item", "itemId": "ImagingStudy/a"})
    assert json.loads((root / "llm" / "focus" / f"{fk}.json").read_text())["result"]["what"] == "w"
    assert json.loads((root / "llm" / "status" / f"{PID}.json").read_text())["cached"] is True
    man = json.loads((root / "manifest.json").read_text())
    assert man["patients"] == [PID] and len(man["chat"]) == 2 and len(man["focus"]) == 1
    n, size, bad = export_demo.scan(out, ["secret-value-123"])
    assert bad == [] and n == len(list(root.rglob("*.json"))) + 40
    (root / "x.txt").write_text("has secret-value-123 inside")
    assert export_demo.scan(out, ["secret-value-123"])[2] == [str(root / "x.txt")]
