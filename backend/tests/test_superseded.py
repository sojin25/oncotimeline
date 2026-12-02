"""Summarize: the "superseded" section (fake client, no paid calls)."""
import asyncio
import json
from types import SimpleNamespace as NS

import pytest

from app import llm, llm_cost, settings, store
from app.llm_models import ChatRequest, SelectionSummary
from app.models import PatientSummary, PatientTimeline, TimelineItem

PID = "p1"
SUMM = PatientSummary(id=PID, name="T", source="siim", has_images=True, main_diagnosis=None, image_kinds=[], report_count=3,
                      study_count=2, gender=None, birth_date=None, has_clinical=False)


def item(id_, lane, date, label):
    return TimelineItem(id=id_, lane=lane, date=date, label=label, title=label)


ITEMS = [item("ImagingStudy/a", "imaging", "2000-01-01", "CT"), item("DiagnosticReport/r1", "report", "2000-01-02", "CT"),
         item("DiagnosticReport/r1b", "report", "2000-01-02", "CT"),
         item("ImagingStudy/pet", "imaging", "2000-04-19", "PET/CT"), item("DiagnosticReport/r2", "report", "2000-04-19", "PET/CT"),
         item("DiagnosticReport/late", "report", "2000-06-01", "CT"), item("Observation/off", "lab", "2000-02-01", "CEA")]
TL = PatientTimeline(patient=SUMM, items=ITEMS)
TARGETS = ["ImagingStudy/a", "DiagnosticReport/r1", "DiagnosticReport/r1b", "ImagingStudy/pet", "DiagnosticReport/r2",
           "DiagnosticReport/late"]


def row(was, w, now, n):
    return {"was": was, "wasCiteIds": w, "now": now, "nowCiteIds": n}


GOOD = row("Adenopathy up to 2.7 cm", ["DiagnosticReport/r1"], "Adenopathy decreased", ["DiagnosticReport/r2"])


def raw(rows):
    return {"intro": "x", "course": [], "lookAt": [], "suggestions": [], "clinicalHistory": "h", "superseded": rows}


class Fake:
    def __init__(self, *r):
        self.r, self.calls = list(r), []

    async def create(self, **kw):
        self.calls.append(kw)
        return self.r.pop(0)


def resp(obj):
    u = NS(input_tokens=1000, output_tokens=500, cache_creation_input_tokens=0, cache_read_input_tokens=0)
    return NS(content=[NS(type="text", text=json.dumps(obj))], stop_reason="end_turn", usage=u)


@pytest.fixture(autouse=True)
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(llm_cost, "DATA", tmp_path)
    monkeypatch.setattr(settings, "SETTINGS_FILE", tmp_path / "settings.json")
    monkeypatch.setenv("LLM_MODEL", "claude-sonnet-5-5")

    async def get_timeline(pid):
        return TL

    async def fhir_read(rtype, rid):
        return {"conclusion": "Impression: mass."}

    monkeypatch.setattr(store, "get_timeline", get_timeline)
    monkeypatch.setattr(store, "fhir_read", fhir_read)
    llm._records.clear()
    yield
    llm.set_client(None)


def summarize(rows, **kw):
    llm.set_client(Fake(resp(raw(rows))))
    req = ChatRequest.model_validate({"screen": "patient", "patientId": PID, "kind": "summarize", "message": kw.pop("msg", "s"),
                                      "summarizeItemIds": TARGETS, "anchorItemId": "ImagingStudy/pet"})

    async def go():
        return [e async for e in llm.chat_events(req)]
    evs = asyncio.run(go())
    return next(e for e in evs if e["type"] == "selection_summary")["result"]["superseded"]


def test_field_parsed_validated_and_in_schema_and_prompt():
    fake = Fake(resp(raw([GOOD])))
    llm.set_client(fake)
    req = ChatRequest.model_validate({"screen": "patient", "patientId": PID, "kind": "summarize", "message": "s",
                                      "summarizeItemIds": TARGETS, "anchorItemId": "ImagingStudy/pet"})
    evs = asyncio.run(_collect(req))
    sup = next(e for e in evs if e["type"] == "selection_summary")["result"]["superseded"]
    assert sup == [GOOD]  # camelCase on the wire
    schema = fake.calls[0]["output_config"]["format"]["schema"]
    assert "superseded" in schema["required"] and schema["properties"]["superseded"]["items"]["required"] == [
        "was", "wasCiteIds", "now", "nowCiteIds"]
    assert "Superseded by later records" in fake.calls[0]["messages"][-1]["content"]


async def _collect(req):
    return [e async for e in llm.chat_events(req)]


def test_wrong_date_order_and_same_day_dropped():
    reversed_ = row("a", ["DiagnosticReport/r2"], "b", ["DiagnosticReport/r1"])
    same_day = row("a", ["DiagnosticReport/r1"], "b", ["DiagnosticReport/r1b"])
    mixed = row("a", ["DiagnosticReport/r1"], "b", ["DiagnosticReport/r1b", "DiagnosticReport/r2"])  # one `now` not later: strict
    assert summarize([reversed_, same_day, mixed, GOOD]) == [GOOD]


def test_uncited_side_dropped_and_invalid_ids_removed():
    no_was = row("a", ["Nope/1"], "b", ["DiagnosticReport/r2"])
    no_now = row("a", ["DiagnosticReport/r1"], "b", [])
    outside = row("a", ["DiagnosticReport/r1"], "b", ["Observation/off"])  # in the record, but not a summarize target
    kept = row("a", ["DiagnosticReport/r1", "Zzz/9"], "b", ["DiagnosticReport/r2"])
    out = summarize([no_was, no_now, outside, kept])
    assert len(out) == 1 and out[0]["wasCiteIds"] == ["DiagnosticReport/r1"]


def test_nothing_after_the_anchor_is_used():
    after = row("a", ["DiagnosticReport/r2"], "b", ["DiagnosticReport/late"])
    assert summarize([after]) == []


def test_more_than_five_trimmed_in_order():
    rows = [row(f"was {i}", ["DiagnosticReport/r1"], f"now {i}", ["DiagnosticReport/r2"]) for i in range(8)]
    out = summarize(rows)
    assert [r["was"] for r in out] == [f"was {i}" for i in range(5)]


def test_old_recording_without_the_field_loads():
    old = {"itemIds": ["a"], "anchorItemId": None, "course": [], "lookAt": [], "rows": [], "suggestions": [], "clinicalHistory": ""}
    s = SelectionSummary.model_validate(old)
    assert s.superseded == []
    assert s.model_dump(by_alias=True)["superseded"] == []


def test_old_cache_entry_under_v3_key_is_not_served(monkeypatch):
    by_id = {i.id: i for i in ITEMS}
    req = ChatRequest.model_validate({"screen": "patient", "patientId": PID, "kind": "summarize", "message": "s",
                                      "summarizeItemIds": TARGETS, "anchorItemId": "ImagingStudy/pet"})
    key, _ = llm.chat_cache_key(req, by_id)
    import hashlib
    sig = hashlib.sha1("|".join(by_id).encode()).hexdigest()
    old = llm_cost.cache_key({"model": llm_cost.cache_model(), "kind": "summarize", "patientId": PID, "record": sig, "v": 3,
                              "targets": sorted(TARGETS), "anchor": "ImagingStudy/pet", "message": "s"})
    assert old != key  # the version is part of the key
    llm_cost.cache_put(old, [{"type": "text", "delta": "stale"}])
    llm.set_client(Fake(resp(raw([GOOD]))))
    evs = asyncio.run(_collect(req))
    assert not any(e.get("delta") == "stale" for e in evs) and any(e["type"] == "selection_summary" for e in evs)
