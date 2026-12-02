"""Reading flags in the LLM input, cache keys and citation checks (fake client, no paid calls)."""
import asyncio
import json
from types import SimpleNamespace as NS

import pytest

from app import llm, llm_cost, settings, store
from app.llm_models import ChatRequest, FocusRequest
from app.models import PatientSummary, PatientTimeline, ReadingFlag, TimelineItem

PID = "p1"
SUMM = PatientSummary(id=PID, name="Test", source="siim", has_images=True, main_diagnosis="X", image_kinds=["PET/CT"],
                      report_count=0, study_count=2, gender=None, birth_date=None, has_clinical=False)


def item(id_, lane, date, label, **kw):
    return TimelineItem(id=id_, lane=lane, date=date, label=label, title=label, **kw)


ITEMS = [item("ImagingStudy/a", "imaging", "2000-01-01", "CT"),
         item("ImagingStudy/pet", "imaging", "2000-04-19", "PET/CT", linked_ids=["DiagnosticReport/pet"]),
         item("DiagnosticReport/pet", "report", "2000-04-19", "PET/CT", linked_ids=["ImagingStudy/pet"]),
         item("MedicationRequest/chemo", "medication", "2000-03-01", "carboplatin", end_date="2000-04-12"),
         item("Observation/other", "lab", "2000-04-01", "CEA")]
FLAG = ReadingFlag(id="ImagingStudy/pet:chemo", item_id="ImagingStudy/pet", kind="chemo",
                   title="Chemotherapy ended 7 days before this scan", detail="Carboplatin ended 2000-04-12.", days=7,
                   source_ids=["MedicationRequest/chemo"])
TL_FLAGS = PatientTimeline(patient=SUMM, items=ITEMS, flags=[FLAG])
TL_PLAIN = PatientTimeline(patient=SUMM, items=ITEMS)
TL = {"x": TL_FLAGS}


def usage():
    return NS(input_tokens=1000, output_tokens=500, cache_creation_input_tokens=2000, cache_read_input_tokens=10000)


def text_resp(t):
    return NS(content=[NS(type="text", text=t)], stop_reason="end_turn", usage=usage())


class Fake:
    def __init__(self, *responses):
        self.responses, self.calls = list(responses), []

    async def create(self, **kw):
        self.calls.append(kw)
        return self.responses.pop(0)


@pytest.fixture(autouse=True)
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(llm_cost, "DATA", tmp_path)
    monkeypatch.setattr(settings, "SETTINGS_FILE", tmp_path / "settings.json")
    for n in ("LLM_PROVIDER", "LLM_NOTE_MODEL", "LLM_BASE_URL", "OPENAI_API_KEY", "LLM_COMPAT_API_KEY"):
        monkeypatch.delenv(n, raising=False)
    monkeypatch.setenv("LLM_MODEL", "claude-sonnet-5-5")
    TL["x"] = TL_FLAGS

    async def get_timeline(pid):
        return TL["x"] if pid == PID else None

    async def fhir_read(rtype, rid):
        return {"conclusion": "Impression: mass."}

    monkeypatch.setattr(store, "get_timeline", get_timeline)
    monkeypatch.setattr(store, "fhir_read", fhir_read)
    llm._records.clear()
    yield
    llm.set_client(None)


def run_chat(**kw):
    base = {"screen": "patient", "patientId": PID, "kind": "message", "message": "hi"}
    req = ChatRequest.model_validate({**base, **kw})

    async def go():
        return [e async for e in llm.chat_events(req)]
    return asyncio.run(go())


RAW = {"intro": "Scans.", "course": [], "suggestions": [], "clinicalHistory": "h",
       "lookAt": [{"text": "Chemotherapy ended a week before the scan, which may affect uptake. [[MedicationRequest/chemo]]",
                   "citeIds": ["MedicationRequest/chemo", "Observation/other"]}]}
SUMMARIZE = dict(kind="summarize", summarizeItemIds=["ImagingStudy/a", "ImagingStudy/pet"], anchorItemId="ImagingStudy/pet")


def last_user(fake):
    return fake.calls[-1]["messages"][-1]["content"]


def test_summarize_block_only_when_flags_exist():
    fake = Fake(text_resp(json.dumps(RAW)))
    llm.set_client(fake)
    run_chat(**SUMMARIZE)
    u = last_user(fake)
    assert "Reading cautions for the anchor study" in u and "Chemotherapy ended 7 days before this scan" in u
    assert "[[MedicationRequest/chemo]]" in u and "What to look at now" in u

    TL["x"] = TL_PLAIN
    fake2 = Fake(text_resp(json.dumps(RAW)))
    llm.set_client(fake2)
    run_chat(**SUMMARIZE)
    assert "Reading cautions" not in last_user(fake2)

    # flags of another study do not appear for this anchor
    TL["x"] = TL_FLAGS
    fake3 = Fake(text_resp(json.dumps(RAW)))
    llm.set_client(fake3)
    run_chat(**{**SUMMARIZE, "anchorItemId": "ImagingStudy/a"})
    assert "Reading cautions" not in last_user(fake3)


def test_flag_source_outside_targets_kept_but_unknown_dropped():
    fake = Fake(text_resp(json.dumps(RAW)))
    llm.set_client(fake)
    evs = run_chat(**SUMMARIZE)
    sel = next(e for e in evs if e["type"] == "selection_summary")["result"]
    assert sel["lookAt"][0]["citeIds"] == ["MedicationRequest/chemo"]  # flag source kept, "Observation/other" dropped
    assert "[[MedicationRequest/chemo]]" in sel["lookAt"][0]["text"]
    # without the flag the same citation is dropped (not a target)
    TL["x"] = TL_PLAIN
    llm.set_client(Fake(text_resp(json.dumps(RAW))))
    evs = run_chat(**SUMMARIZE)
    sel = next(e for e in evs if e["type"] == "selection_summary")["result"]
    assert sel["lookAt"] == []
    # an id outside both targets and flag sources is still dropped
    TL["x"] = TL_FLAGS
    raw = {**RAW, "lookAt": [{"text": "x [[Observation/other]]", "citeIds": ["Observation/other"]}]}
    llm.set_client(Fake(text_resp(json.dumps(raw))))
    sel = next(e for e in run_chat(**SUMMARIZE, message="again") if e["type"] == "selection_summary")["result"]
    assert sel["lookAt"] == []


def test_cache_key_changes_with_flags_and_days():
    req = ChatRequest.model_validate({"screen": "patient", "patientId": PID, **SUMMARIZE, "message": "Summarize"})
    by_id = {i.id: i for i in ITEMS}
    k0, _ = llm.chat_cache_key(req, by_id)
    k_none, _ = llm.chat_cache_key(req, by_id, [])
    k1, _ = llm.chat_cache_key(req, by_id, [FLAG])
    k2, _ = llm.chat_cache_key(req, by_id, [FLAG.model_copy(update={"days": 8})])
    assert k0 == k_none  # no flags: key as before, recorded answers stay valid
    assert len({k0, k1, k2}) == 3
    # demo recording key ignores flags
    from app import demokey
    assert demokey.chat_key(PID, "summarize", "Summarize", ["a"], "b") == demokey.chat_key(PID, "summarize", "Summarize", ["a"], "b")
    fr = FocusRequest.model_validate({"patientId": PID, "target": {"kind": "item", "itemId": "ImagingStudy/pet"}})
    assert llm.focus_cache_key(fr, by_id) == llm.focus_cache_key(fr, by_id, [])
    assert llm.focus_cache_key(fr, by_id) != llm.focus_cache_key(fr, by_id, [FLAG])


def test_stale_cached_answer_not_served_when_flags_appear():
    raw = json.dumps(RAW)
    fake = Fake(text_resp(raw), text_resp(raw))
    llm.set_client(fake)
    TL["x"] = TL_PLAIN
    run_chat(**SUMMARIZE)
    run_chat(**SUMMARIZE)
    assert len(fake.calls) == 1  # same record, no flags: cached
    TL["x"] = TL_FLAGS
    run_chat(**SUMMARIZE)
    assert len(fake.calls) == 2  # flags appeared: new key


def test_message_gets_flags_of_the_open_study_via_report():
    fake = Fake(text_resp("Maybe. [[ImagingStudy/pet]]"), text_resp("Plain. [[ImagingStudy/a]]"))
    llm.set_client(fake)
    run_chat(view={"selectedItemId": "DiagnosticReport/pet"})  # report -> linked study
    assert "Reading cautions for the study open on screen" in last_user(fake)
    run_chat(message="other", view={"selectedItemId": "ImagingStudy/a"})
    assert "Reading cautions" not in last_user(fake)


def test_focus_item_gets_flags_only_for_that_study():
    raw = {"what": "w", "related": [], "sections": [{"heading": "What to look for", "points": []}]}
    fake = Fake(text_resp(json.dumps(raw)), text_resp(json.dumps(raw)))
    llm.set_client(fake)
    for iid in ("ImagingStudy/pet", "ImagingStudy/a"):
        asyncio.run(llm.focus(FocusRequest.model_validate({"patientId": PID, "target": {"kind": "item", "itemId": iid}})))
    assert "Reading cautions for the target study" in fake.calls[0]["messages"][-1]["content"]
    assert "[[MedicationRequest/chemo]]" in fake.calls[0]["messages"][-1]["content"]
    assert "Reading cautions" not in fake.calls[1]["messages"][-1]["content"]
