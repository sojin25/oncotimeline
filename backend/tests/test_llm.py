"""LLM tests with a fake Claude client (no API key needed)."""
import asyncio
import json
from types import SimpleNamespace as NS

import pytest
from fastapi.testclient import TestClient

from app import llm, llm_cost, settings, store
from app.llm_models import ChatRequest, FocusRequest
from app.models import PatientSummary, PatientTimeline, TimelineItem

PID = "p1"
SUMM = PatientSummary(id=PID, name="Test", source="siim", has_images=True, main_diagnosis="X", image_kinds=["CT"],
                      report_count=1, study_count=2, gender=None, birth_date=None, has_clinical=False)


def item(id_, lane="imaging", date="2000-01-01", label="CT"):
    return TimelineItem(id=id_, lane=lane, date=date, label=label, title=label)


TL = PatientTimeline(patient=SUMM, items=[
    item("ImagingStudy/a", date="2000-01-01"), item("ImagingStudy/b", date="2000-03-01", label="PET/CT"),
    item("DiagnosticReport/r", lane="report", date="2000-01-02", label="Report").model_copy(update={"has_report_text": True}),
    item("Observation/c", lane="lab", date="2000-02-01", label="CEA")])


def usage(i=1000, o=500, cc=2000, cr=10000):
    return NS(input_tokens=i, output_tokens=o, cache_creation_input_tokens=cc, cache_read_input_tokens=cr)


def text_resp(t, **kw):
    return NS(content=[NS(type="text", text=t)], stop_reason="end_turn", usage=kw.get("usage", usage()))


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
    monkeypatch.delenv("LLM_PATIENT_LIMIT_USD", raising=False)
    monkeypatch.delenv("LLM_TOTAL_LIMIT_USD", raising=False)

    async def get_timeline(pid):
        return TL if pid == PID else None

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


def types(evs):
    return [e["type"] for e in evs]


def test_summary_drops_uncited_and_invalid_ids():
    fake = Fake(text_resp("Scan one showed a mass. [[ImagingStudy/a]] No citation here. Bad id. [[Nope/1]] "
                          "Mixed [[Nope/2]][[DiagnosticReport/r]] ok."))
    llm.set_client(fake)
    evs = run_chat(kind="summary")
    txt = "".join(e["delta"] for e in evs if e["type"] == "text")
    assert "[[Nope" not in txt and "No citation" not in txt and "Bad id" not in txt
    assert "[[ImagingStudy/a]]" in txt and "[[DiagnosticReport/r]]" in txt
    assert types(evs)[0] == "tool" and types(evs)[-2:] == ["meta", "done"]


def test_message_removes_invalid_ids_keeps_sentence():
    llm.set_client(Fake(text_resp("The CEA is up [[Observation/c]] and [[Fake/9]].")))
    txt = "".join(e["delta"] for e in run_chat() if e["type"] == "text")
    assert txt == "The CEA is up [[Observation/c]] and."


def test_selection_summary_limited_to_targets_and_anchor():
    raw = {"intro": "Two scans [[ImagingStudy/a]] [[ImagingStudy/b]].",
           "course": [{"text": "Mass seen.", "citeIds": ["ImagingStudy/a", "ImagingStudy/b", "Zzz/1"]},
                      {"text": "No valid", "citeIds": ["Zzz/1"]}],
           "lookAt": [{"text": "Check the lesion.", "citeIds": ["ImagingStudy/b"]},
                      {"text": "Check marker.", "citeIds": ["ImagingStudy/a"]}],
           "rows": [{"itemId": "ImagingStudy/b", "date": "x", "kind": "LLM", "keyFacts": []}],  # ignored
           "suggestions": [{"text": "Consider X", "citeIds": ["ImagingStudy/b"]}],
           "clinicalHistory": "Lung mass [[ImagingStudy/a]] treated. Follow-up [[Bad/1]] ."}
    fake = Fake(text_resp(json.dumps(raw)))
    llm.set_client(fake)
    evs = run_chat(kind="summarize", summarizeItemIds=["ImagingStudy/a", "Observation/c", "Bogus/1"])
    sel = next(e for e in evs if e["type"] == "selection_summary")["result"]
    assert sel["itemIds"] == ["ImagingStudy/a", "Observation/c"]
    assert sel["anchorItemId"] == "ImagingStudy/a"  # newest imaging among targets (b is not a target)
    assert [r["itemId"] for r in sel["rows"]] == ["ImagingStudy/a", "Observation/c"]  # built by the server
    assert [p["citeIds"] for p in sel["course"]] == [["ImagingStudy/a"]]
    assert [p["text"] for p in sel["lookAt"]] == ["Check marker."]
    assert sel["suggestions"] == [{"text": "Consider X", "citeIds": []}]  # kept, cite outside targets removed
    assert "summary" not in sel
    assert sel["clinicalHistory"] == "Lung mass treated. Follow-up."
    txt = "".join(e["delta"] for e in evs if e["type"] == "text")
    assert "ImagingStudy/b" not in txt
    assert fake.calls[0]["output_config"]["format"]["type"] == "json_schema"
    assert "temperature" not in fake.calls[0] and "thinking" not in fake.calls[0]
    assert "Anchor study (the one being read now): ImagingStudy/a" in fake.calls[0]["messages"][-1]["content"]


def test_anchor_explicit_and_in_cache_key():
    raw = {"intro": "", "course": [], "lookAt": [], "rows": [], "suggestions": [], "clinicalHistory": "h"}
    fake = Fake(text_resp(json.dumps(raw)), text_resp(json.dumps(raw)))
    llm.set_client(fake)
    ids = ["ImagingStudy/a", "ImagingStudy/b"]
    e1 = run_chat(kind="summarize", summarizeItemIds=ids, anchorItemId="ImagingStudy/a")
    assert next(e for e in e1 if e["type"] == "selection_summary")["result"]["anchorItemId"] == "ImagingStudy/a"
    e2 = run_chat(kind="summarize", summarizeItemIds=ids, anchorItemId="ImagingStudy/b")
    assert len(fake.calls) == 2  # different anchor -> not a cache hit
    assert next(e for e in e2 if e["type"] == "selection_summary")["result"]["anchorItemId"] == "ImagingStudy/b"
    run_chat(kind="summarize", summarizeItemIds=ids, anchorItemId="ImagingStudy/b")
    assert len(fake.calls) == 2


def test_default_patient_limit_is_3():
    assert llm_cost.patient_limit() == 3.0
    fake = Fake(text_resp("x [[ImagingStudy/a]]"))
    llm.set_client(fake)
    llm_cost.add_spend(PID, 3.0)
    evs = run_chat()
    assert fake.calls == []
    assert next(e for e in evs if e["type"] == "error")["message"] == "AI budget for this patient reached ($3.00)."
    assert types(evs)[-2:] == ["meta", "done"]


def test_ui_tool_validation_rejects_unknown_ids():
    by_id = {i.id: i for i in TL.items}
    assert llm.validate_tool("open_study", {"itemId": "ImagingStudy/zzz"}, by_id) is None
    assert llm.validate_tool("compare", {"itemIds": ["ImagingStudy/a", "Observation/c"]}, by_id) is None  # not imaging
    assert llm.validate_tool("compare", {"itemIds": ["ImagingStudy/a", "ImagingStudy/a"]}, by_id) is None
    assert llm.validate_tool("set_timeline_lanes", {"lanes": ["imaging", "bogus"]}, by_id) is None
    assert llm.validate_tool("set_time_range", {"from": "2000-05-01", "to": "2000-01-01"}, by_id) is None
    act, summ = llm.validate_tool("compare", {"itemIds": ["ImagingStudy/a", "ImagingStudy/b"]}, by_id)
    assert act == {"type": "compare", "itemIds": ["ImagingStudy/a", "ImagingStudy/b"]}
    assert summ == "CT 2000-01-01, PET/CT 2000-03-01"
    assert llm.validate_tool("set_time_range", {"from": None, "to": None}, by_id)[0] == \
        {"type": "set_time_range", "from": None, "to": None}


def test_message_emits_only_valid_ui_actions():
    resp = NS(content=[NS(type="text", text="Opening. [[ImagingStudy/a]]"),
                       NS(type="tool_use", name="open_study", input={"itemId": "ImagingStudy/a"}),
                       NS(type="tool_use", name="open_study", input={"itemId": "Evil/1"})],
              stop_reason="tool_use", usage=usage())
    llm.set_client(Fake(resp))
    evs = run_chat()
    uis = [e for e in evs if e["type"] == "ui"]
    assert uis == [{"type": "ui", "action": {"type": "open_study", "itemId": "ImagingStudy/a"}}]


def test_budget_blocks_call():
    fake = Fake(text_resp("x [[ImagingStudy/a]]"))
    llm.set_client(fake)
    llm_cost.add_spend(PID, 3.0)
    evs = run_chat()
    assert fake.calls == []
    err = next(e for e in evs if e["type"] == "error")
    assert err["message"] == "AI budget for this patient reached ($3.00)."
    assert types(evs)[-2:] == ["meta", "done"]


def test_total_budget_and_focus_429(monkeypatch):
    monkeypatch.setenv("LLM_TOTAL_LIMIT_USD", "1")
    fake = Fake()
    llm.set_client(fake)
    llm_cost.add_spend("other", 1.5)
    r = TestClient(__import__("app.main", fromlist=["app"]).app).post(
        "/api/focus", json={"patientId": PID, "target": {"kind": "item", "itemId": "ImagingStudy/a"}})
    assert r.status_code == 429 and "message" in r.json() and fake.calls == []


def test_cost_accounting_and_persistence():
    # sonnet: (1000*2 + 500*10 + 2000*2.5 + 10000*0.1) / 1e6
    assert llm_cost.cost_of(usage(), "claude-sonnet-5-5") == pytest.approx(0.013)
    assert llm_cost.cost_of(usage(), "claude-opus-5-5") == pytest.approx(0.026)
    it = NS(input_tokens=0, output_tokens=0, cache_creation_input_tokens=0, cache_read_input_tokens=0,
            iterations=[usage(), usage()])
    assert llm_cost.cost_of(it, "claude-sonnet-5-5") == pytest.approx(0.026)
    llm.set_client(Fake(text_resp("a [[ImagingStudy/a]].")))
    evs = run_chat(kind="summary")
    m = next(e for e in evs if e["type"] == "meta")["meta"]
    assert m["costUsd"] == pytest.approx(0.013) and m["patientSpentUsd"] == pytest.approx(0.013)
    assert m["cached"] is False and m["modelLabel"] == "Claude Sonnet 5.5" and m["patientLimitUsd"] == 3
    assert llm_cost.spent(PID)[0] == pytest.approx(0.013)  # re-read from usage.json


def test_cache_hit_skips_claude():
    fake = Fake(text_resp("a [[ImagingStudy/a]]."))
    llm.set_client(fake)
    first = run_chat(kind="summary")
    second = run_chat(kind="summary")
    assert len(fake.calls) == 1
    m = next(e for e in second if e["type"] == "meta")["meta"]
    assert m["cached"] is True and m["costUsd"] == 0
    t = lambda evs: "".join(e["delta"] for e in evs if e["type"] == "text")  # noqa: E731
    assert t(first) == t(second)


def test_not_configured_is_clean_error(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    llm.set_client(None)
    evs = run_chat(kind="summary")
    assert next(e for e in evs if e["type"] == "error")["message"] == "AI is not configured."
    assert types(evs)[-1] == "done"


def test_refusal_and_api_error_do_not_crash():
    llm.set_client(Fake(NS(content=[], stop_reason="refusal", usage=usage())))
    evs = run_chat()
    assert "error" in types(evs) and types(evs)[-1] == "done"

    class Boom:
        async def create(self, **kw):
            import anthropic
            import httpx
            raise anthropic.APIConnectionError(request=httpx.Request("POST", "http://x"))
    llm.set_client(Boom())
    evs = run_chat(message="other question")
    assert next(e for e in evs if e["type"] == "error")["message"] == "Could not reach the AI service."


def test_focus_filters_ids_and_forces_targets():
    raw = {"what": "A CT scan [[ImagingStudy/a]] [[Bad/1]]",
           "related": [{"itemId": "DiagnosticReport/r", "why": "report"}, {"itemId": "Bad/2", "why": "x"}],
           "sections": [{"heading": "What to look for",
                         "points": [{"text": "Mass", "citeIds": ["ImagingStudy/a", "Bad/3"]}]}]}
    fake = Fake(text_resp(json.dumps(raw)))
    llm.set_client(fake)
    req = FocusRequest.model_validate({"patientId": PID, "target": {"kind": "item", "itemId": "ImagingStudy/a"}})
    res = asyncio.run(llm.focus(req))
    r = res.result.model_dump(by_alias=True)
    assert r["targetIds"] == ["ImagingStudy/a"] and r["kind"] == "item"
    assert r["what"] == "A CT scan [[ImagingStudy/a]]"
    assert [x["itemId"] for x in r["related"]] == ["DiagnosticReport/r"]
    assert r["sections"][0]["points"][0]["citeIds"] == ["ImagingStudy/a"]
    res2 = asyncio.run(llm.focus(req))
    assert res2.meta.cached is True and len(fake.calls) == 1


def test_system_blocks_are_cached_first():
    fake = Fake(text_resp("a [[ImagingStudy/a]]."))
    llm.set_client(fake)
    run_chat(kind="summary")
    sysb = fake.calls[0]["system"]
    assert all(b["cache_control"] == {"type": "ephemeral"} for b in sysb)
    assert "ImagingStudy/a | imaging" in sysb[1]["text"] and "Impression: mass." in sysb[1]["text"]


# ---------- N-18 ----------
def note_item(i, date):
    return item(f"DocumentReference/n{i}", lane="encounter", date=date, label="Visit").model_copy(
        update={"has_report_text": True})


HAIKU_JSON = json.dumps({"visitReason": "Cough", "newProblems": ["Bronchitis", "a", "b", "c"], "assessment": "Acute bronchitis.",
                         "plan": ["Rest", "Fluids"]})
HAIKU_USAGE = NS(input_tokens=1000, output_tokens=100, cache_creation_input_tokens=0, cache_read_input_tokens=0)


class Router:
    """Fake that answers Haiku note calls and Sonnet calls separately."""
    def __init__(self, sonnet):
        self.sonnet, self.calls = sonnet, []

    async def create(self, **kw):
        self.calls.append(kw)
        if "haiku" in kw["model"]:
            return NS(content=[NS(type="text", text=HAIKU_JSON)], stop_reason="end_turn", usage=HAIKU_USAGE)
        return self.sonnet


def with_notes(monkeypatch, n):
    tl = PatientTimeline(patient=SUMM, items=TL.items + [note_item(k, f"2000-02-{k + 1:02d}") for k in range(n)])

    async def get_timeline(pid):
        return tl if pid == PID else None

    async def fhir_read(rtype, rid):
        return {"conclusion": "Impression: mass.", "content": [{"attachment": {
            "contentType": "text/plain", "data": "Q2xpbmljIG5vdGUgYm9keQ=="}}]}
    monkeypatch.setattr(store, "get_timeline", get_timeline)
    monkeypatch.setattr(store, "fhir_read", fhir_read)


def test_notes_structured_by_haiku_cached_and_used_in_block(monkeypatch):
    with_notes(monkeypatch, 3)
    router = Router(text_resp("Fine [[ImagingStudy/a]]."))
    llm.set_client(router)
    evs = run_chat(kind="summary")
    haiku = [c for c in router.calls if "haiku" in c["model"]]
    assert len(haiku) == 3
    assert haiku[0]["output_config"]["effort"] == "low" and haiku[0]["output_config"]["format"]["schema"] == llm.notes_mod.SCHEMA
    block = next(c for c in router.calls if "sonnet" in c["model"])["system"][1]["text"]
    assert "Cough · Acute bronchitis. · new: Bronchitis; a; b · plan: Rest; Fluids" in block  # new problems capped at 3
    assert "Clinic note body" not in block
    m = next(e for e in evs if e["type"] == "meta")["meta"]
    haiku_cost = 3 * (1000 * 0.10 + 100 * 0.50) / 1e6
    assert m["costUsd"] == pytest.approx(0.013 + haiku_cost)
    assert m["modelLabel"] == "Claude Sonnet 5.5 + Haiku 5.5 (notes)" and m["model"] == "claude-sonnet-5-5"
    assert llm_cost.spent(PID)[0] == pytest.approx(0.013 + haiku_cost)
    # a different question: notes come from disk, no new Haiku calls
    router.sonnet = text_resp("Answer [[ImagingStudy/a]].")
    run_chat(message="what now?")
    assert len([c for c in router.calls if "haiku" in c["model"]]) == 3


def test_more_than_60_unstructured_notes_is_refused(monkeypatch):
    with_notes(monkeypatch, 61)
    router = Router(text_resp("x [[ImagingStudy/a]]."))
    llm.set_client(router)
    evs = run_chat(kind="summary")
    assert router.calls == []
    assert next(e for e in evs if e["type"] == "error")["message"] == \
        "This patient has 61 unstructured notes; ask the team to pre-process them."


def test_too_many_summarize_targets(monkeypatch):
    with_notes(monkeypatch, 0)
    many = [f"DocumentReference/n{k}" for k in range(41)]
    tl = PatientTimeline(patient=SUMM, items=[note_item(k, "2000-02-01") for k in range(41)])

    async def get_timeline(pid):
        return tl
    monkeypatch.setattr(store, "get_timeline", get_timeline)
    fake = Fake()
    llm.set_client(fake)
    evs = run_chat(kind="summarize", summarizeItemIds=many)
    assert fake.calls == []
    assert next(e for e in evs if e["type"] == "error")["message"] == \
        "Too many items (41). Narrow the period or pick lanes, or summarize the last 12 months."


def test_rows_built_deterministically():
    items = [item("DiagnosticReport/r", lane="report", date="2000-01-02", label="CT").model_copy(update={"has_report_text": True}),
             item("Observation/c", lane="lab", date="2000-02-01", label="CEA").model_copy(
                 update={"value": 7.5, "unit": "ng/mL", "ref_high": 5.0}),
             item("MedicationRequest/m", lane="medication", date="2000-01-01", label="Metformin").model_copy(
                 update={"title": "Metformin (2 orders)", "end_date": "2000-06-01"}),
             item("Condition/d", lane="diagnosis", date="2000-01-01", label="Lung cancer"),
             item("DocumentReference/v", lane="encounter", date="2000-03-01", label="Visit")]
    by_id = {i.id: i for i in items}
    notes = {"DocumentReference/v": {"visitReason": "Cough", "assessment": "Bronchitis."}}
    rows = asyncio.run(llm.build_rows(list(by_id), by_id, notes))
    got = {r.item_id: (r.date, r.kind, r.key_facts) for r in rows}
    assert got["DiagnosticReport/r"] == ("2000-01-02", "CT", ["Impression: mass."])
    assert got["Observation/c"] == ("2000-02-01", "CEA", ["7.5 ng/mL", "1 value, 1 above ref"])
    assert got["MedicationRequest/m"][1:] == ("Rx", ["Metformin (2 orders): 2000-01-01–2000-06-01"])
    assert got["Condition/d"][1] == "Diagnosis"
    assert got["DocumentReference/v"] == ("2000-03-01", "Visit", ["Cough", "Bronchitis."])
    assert [r.date for r in rows] == sorted(r.date for r in rows)
    assert llm.first_sentence("A" * 200 + ". B.").endswith("…") and len(llm.first_sentence("A" * 200)) == 140


def med(id_, start, end=None, active=False, name="Lisinopril 10 MG"):
    return {"id": id_, "name": name, "start": start, "end": end, "active": active, "synthetic": False}


def test_merge_medications():
    from app.timeline import merge_medications
    out = merge_medications([
        med("m1", "2000-01-01", "2000-06-01"), med("m2", "2000-06-01", "2000-12-01"),  # contiguous
        med("m3", "2001-09-01"),                                                         # repeat within 400 days of 2000-12-01? no, 273 days -> yes
        med("m4", "2005-01-01", "2005-02-01"),                                           # far later -> separate course
        med("x1", "2000-03-01", name="  lisinopril   10 mg ")])                          # same normalized name
    by = {i.id: i for i in out}
    assert set(by) == {"m1", "m4"}
    a = by["m1"]
    assert (a.date, a.end_date, a.title, a.label) == ("2000-01-01", "2001-09-01", "Lisinopril 10 MG (4 orders)", "Lisinopril 10 MG")
    assert (by["m4"].date, by["m4"].end_date, by["m4"].title) == ("2005-01-01", "2005-02-01", "Lisinopril 10 MG")


def test_merge_medications_open_ended_when_latest_active():
    from app.timeline import merge_medications
    out = merge_medications([med("a", "2000-01-01", "2000-03-01"), med("b", "2000-06-01", None, active=True),
                             med("o", "2000-01-01", name="Other")])
    by = {i.id: i for i in out}
    assert by["a"].end_date is None and by["a"].title.endswith("(2 orders)")
    assert by["o"].end_date == "2000-01-01"  # no end, not active -> its own date


def lab(id_, date, v, label="CEA", hi=5.0):
    return item(id_, lane="lab", date=date, label=label).model_copy(update={"value": v, "unit": "ng/mL", "ref_high": hi})


def test_effective_count_counts_lab_tests_not_points():
    its = [lab(f"Observation/c{k}", f"2000-01-{k + 1:02d}", 1.0 + k) for k in range(30)] + \
          [lab(f"Observation/h{k}", f"2000-02-{k + 1:02d}", 1.0, label="Hb", hi=None) for k in range(10)] + \
          [item(f"ImagingStudy/s{k}") for k in range(5)]
    by_id = {i.id: i for i in its}
    assert llm.effective_count(list(by_id), by_id) == 5 + 2


def test_lab_lines_rows_and_limit_via_chat(monkeypatch):
    labs = [lab(f"Observation/c{k}", f"2000-01-{k + 1:02d}", [4.0, 8.4, 9.1][k % 3]) for k in range(3)]
    others = [item(f"ImagingStudy/s{k}", date=f"2000-03-{k + 1:02d}") for k in range(38)]
    tl = PatientTimeline(patient=SUMM, items=labs * 1 + others)
    by_id = {i.id: i for i in tl.items}
    ids = list(by_id)
    lst = llm.target_listing(ids, by_id).splitlines()
    cea = next(x for x in lst if x.startswith("CEA "))
    assert cea.startswith("CEA (ng/mL, ref ≤5): 2000-01-01 4 (Observation/c0) · 2000-01-02 8.4 ↑ (Observation/c1)")
    assert len(lst) == 38 + 1
    rows = asyncio.run(llm.build_rows(ids, by_id, {}))
    r = next(r for r in rows if r.kind == "CEA")
    assert r.item_id == "Observation/c2" and r.key_facts == ["4→9.1 ng/mL", "3 values, 2 above ref"]
    assert sum(1 for r in rows if r.kind == "CEA") == 1 and len(rows) == 39
    # 38 + 1 lab test = 39 <= 40 -> goes to the model; 41 imaging -> refused
    async def get_timeline(pid):
        return tl
    monkeypatch.setattr(store, "get_timeline", get_timeline)
    raw = {"intro": "", "course": [], "lookAt": [], "suggestions": [], "clinicalHistory": "h"}
    fake = Fake(text_resp(json.dumps(raw)))
    llm.set_client(fake)
    evs = run_chat(kind="summarize", summarizeItemIds=ids)
    assert len(fake.calls) == 1 and "error" not in types(evs)
    assert next(e for e in evs if e["type"] == "tool")["summary"] == PID
    assert "CEA (ng/mL, ref ≤5)" in fake.calls[0]["messages"][-1]["content"]


# ---------- E1 review round 1 ----------
def _status_error(cls, code):
    import httpx
    req = httpx.Request("POST", "http://x")
    return cls("boom", response=httpx.Response(code, request=req), body=None)


@pytest.mark.parametrize("code,cls_name", [(429, "RateLimitError"), (529, "APIStatusError"), (503, "InternalServerError")])
def test_a1_upstream_busy_is_503_not_429(code, cls_name):
    import anthropic

    class Busy:
        async def create(self, **kw):
            raise _status_error(getattr(anthropic, cls_name), code)
    llm.set_client(Busy())
    evs = run_chat(message="q")
    assert next(e for e in evs if e["type"] == "error")["message"] == "AI is busy right now. Please try again in a moment."
    r = TestClient(__import__("app.main", fromlist=["app"]).app).post(
        "/api/focus", json={"patientId": PID, "target": {"kind": "item", "itemId": "ImagingStudy/a"}})
    assert r.status_code == 503 and r.json() == {"message": "AI is busy right now. Please try again in a moment."}


def test_a2_focus_cleaning():
    raw = {"what": "Scan [[ImagingStudy/a]] [[Bad/1]]",
           "related": [{"itemId": "DiagnosticReport/r", "why": "See [[DiagnosticReport/r]] and [[Bad/2]]"}],
           "sections": [{"heading": "Same [[ImagingStudy/a]]",
                         "points": [{"text": "kept [[ImagingStudy/a]]", "citeIds": ["ImagingStudy/a"]},
                                    {"text": "dropped", "citeIds": ["Bad/3"]}, {"text": "dropped too", "citeIds": []}]}]}
    r = llm.clean_focus(raw, {i.id for i in TL.items}, ["ImagingStudy/a"], "item")
    assert r.what == "Scan [[ImagingStudy/a]]"
    assert r.related[0].why == "See [[DiagnosticReport/r]] and"
    assert r.sections[0].heading == "Same"
    assert [p.text for p in r.sections[0].points] == ["kept [[ImagingStudy/a]]"]


def test_a4_set_time_range_and_lanes_strict():
    by_id = {i.id: i for i in TL.items}
    v = lambda **a: llm.validate_tool("set_time_range", a, by_id)  # noqa: E731
    assert v(**{"from": None, "to": None})[0] == {"type": "set_time_range", "from": None, "to": None}
    for bad in [("", ""), ("2000-01-01", None), (None, "2000-01-01"), ("2000-1-1", "2000-02-01"), ("2000-01-01", "2000-13-01"),
                ("2000-02-30", "2000-03-01"), ("2000-03-01", "2000-01-01"), ("2000", "2001"), (5, 6)]:
        assert v(**{"from": bad[0], "to": bad[1]}) is None, bad
    assert v(**{"from": "2000-01-01", "to": "2000-01-01"})[1] == "2000-01-01 to 2000-01-01"
    assert llm.validate_tool("set_timeline_lanes", {"lanes": []}, by_id) is None
    assert llm.validate_tool("set_timeline_lanes", {"lanes": ["lab"]}, by_id)[0]["lanes"] == ["lab"]


def test_c1_iteration_model_prices():
    it_s = NS(model="claude-sonnet-5-5", input_tokens=1000, output_tokens=0, cache_creation_input_tokens=0, cache_read_input_tokens=0)
    it_o = NS(model="claude-opus-5-5", input_tokens=1000, output_tokens=0, cache_creation_input_tokens=0, cache_read_input_tokens=0)
    it_n = NS(input_tokens=1000, output_tokens=0, cache_creation_input_tokens=0, cache_read_input_tokens=0)  # no model -> request model
    u = NS(input_tokens=0, output_tokens=0, iterations=[it_s, it_o, it_n])
    assert llm_cost.cost_of(u, "claude-sonnet-5-5") == pytest.approx((2000 + 4000 + 2000) / 1e6)


def test_r1_partial_dates_never_raise():
    from app.timeline import day, merge_medications
    assert day("2020-05") == "2020-05-01" and day("2020") == "2020-01-01" and day("2020-05-17T10:00:00Z") == "2020-05-17"
    assert day("garbage") is None and day("2020-13-45") is None and day(None) is None
    out = merge_medications([med("a", "2020-05", "2020"), med("b", "2020-09"), med("c", "bogus"), med("d", "2021")])
    assert out[0].id == "a" and out[0].date == "2020-05-01"
    assert len(out) == 1 and out[0].title.endswith("(3 orders)")
