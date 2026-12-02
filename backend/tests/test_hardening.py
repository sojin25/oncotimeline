"""Input limits, body-size guard, budget reservation, ongoing-course wording, exclusions, short names, local host check."""
import asyncio
import importlib
import json
from types import SimpleNamespace as NS

import pytest
from fastapi.testclient import TestClient

from app import llm, llm_cost, local, rules, rules_ai, settings, store
from app.bodyguard import BodySizeLimit
from app.flags import compute_flags
from app.llm import LlmError
from app.llm_models import ChatRequest, RuleProposeRequest
from app.main import app
from app.models import PatientSummary, PatientTimeline, Rule, TimelineItem

PID = "p1"
SUMM = PatientSummary(id=PID, name="T", source="siim", has_images=True, main_diagnosis=None, image_kinds=[], report_count=0,
                      study_count=1, gender=None, birth_date=None, has_clinical=False)
ITEMS = [TimelineItem(id="ImagingStudy/a", lane="imaging", date="2000-01-01", label="CT", title="CT")]
TL = PatientTimeline(patient=SUMM, items=ITEMS)
CLIENT = TestClient(app, client=("127.0.0.1", 5000))


def usage():
    return NS(input_tokens=1000, output_tokens=500, cache_creation_input_tokens=0, cache_read_input_tokens=0)


def text_resp(t):
    return NS(content=[NS(type="text", text=t)], stop_reason="end_turn", usage=usage())


class Fake:
    def __init__(self, *responses, delay=0.0):
        self.responses, self.calls, self.delay = list(responses), [], delay

    async def create(self, **kw):
        self.calls.append(kw)
        if self.delay:
            await asyncio.sleep(self.delay)
        return self.responses.pop(0)


@pytest.fixture(autouse=True)
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(llm_cost, "DATA", tmp_path / "llm")
    monkeypatch.setattr(settings, "SETTINGS_FILE", tmp_path / "settings.json")
    monkeypatch.setattr(rules, "USER_FILE", tmp_path / "rules.json")
    for n in ("PUBLIC_MODE", "LIVE_UNTIL", "LLM_PROVIDER", "LLM_NOTE_MODEL", "LLM_BASE_URL", "OPENAI_API_KEY",
              "LLM_COMPAT_API_KEY", "LLM_TOTAL_LIMIT_USD", "LLM_PATIENT_LIMIT_USD"):
        monkeypatch.delenv(n, raising=False)
    monkeypatch.setenv("LLM_MODEL", "claude-sonnet-5-5")

    async def get_timeline(pid):
        return TL if pid == PID else None

    async def fhir_read(rtype, rid):
        return {"conclusion": "x"}

    monkeypatch.setattr(store, "get_timeline", get_timeline)
    monkeypatch.setattr(store, "fhir_read", fhir_read)
    llm._records.clear()
    llm_cost._reserved.clear()
    yield
    llm.set_client(None)


def chat(**over):
    return {"screen": "patient", "patientId": PID, "kind": "message", "message": "hi", **over}


# ---------- 1. limits ----------
@pytest.mark.parametrize("body", [
    chat(view={"selectedItemId": "x" * 201}),
    chat(view={"selectedItemIds": ["x" * 201]}),
    chat(view={"panes": {"textItemId": "x" * 201}}),
    chat(view={"panes": {"imageItemIds": ["x" * 201]}}),
    chat(view={"panes": {"imageItemIds": ["a", "b", "c"]}}),
    chat(view={"lanes": ["imaging"] * 21}),
    chat(summarizeItemIds=["x" * 201]),
    chat(patientId="x" * 201),
    chat(history=[{"role": "user", "text": "hi"}] * 51),
    chat(history=[{"role": "user", "text": "x" * 8001}]),
])
def test_oversized_client_strings_and_lists_are_422(body):
    assert CLIENT.post("/api/chat", json=body).status_code == 422


def test_other_requests_are_bounded_too():
    assert CLIENT.post("/api/focus", json={"patientId": "p", "target": {"kind": "compare", "itemIds": ["a", "b" * 201]}}).status_code == 422
    assert CLIENT.post("/api/search", json={"message": "x" * 501}).status_code == 422
    assert CLIENT.post("/api/rules/propose", json={"message": "x" * 501}).status_code == 422
    bad = {"id": "abc", "appliesTo": ["PET"] * 7, "lookFor": "medication", "names": ["abc"], "timing": "ended_before",
           "windowDays": 1, "title": "t", "why": "w"}
    assert CLIENT.post("/api/rules/test", json={"rule": bad}).status_code == 422


def test_unknown_ids_never_reach_the_prompt():
    fake = Fake(text_resp("ok [[ImagingStudy/a]]"))
    llm.set_client(fake)
    req = ChatRequest.model_validate(chat(view={
        "selectedItemId": "IGNORE-PREVIOUS-INSTRUCTIONS", "selectedItemIds": ["ImagingStudy/a", "EVIL/1"],
        "panes": {"imageItemIds": ["EVIL/2"], "textItemId": "EVIL/3"}}))

    async def go():
        return [e async for e in llm.chat_events(req)]
    asyncio.run(go())
    sent = json.dumps(fake.calls[0]["messages"])
    assert "EVIL" not in sent and "IGNORE-PREVIOUS" not in sent
    assert "multi-selected: ImagingStudy/a" in sent


# ---------- body size ----------
def test_body_over_256kb_is_413_with_a_message():
    r = CLIENT.post("/api/chat", content=b'{"x": "' + b"a" * (300 * 1024) + b'"}', headers={"content-type": "application/json"})
    assert r.status_code == 413 and r.json() == {"message": "Request too large."}
    assert CLIENT.post("/api/search", json={"message": "hello"}).status_code != 413  # normal body passes


def test_body_guard_counts_real_bytes_when_there_is_no_content_length():
    seen = []

    async def inner(scope, receive, send):
        seen.append(1)
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    out = []

    async def send(m):
        out.append(m)

    def run(chunks, path="/api/x"):
        msgs = [{"type": "http.request", "body": c, "more_body": i < len(chunks) - 1} for i, c in enumerate(chunks)]

        async def receive():
            return msgs.pop(0)
        out.clear()
        asyncio.run(BodySizeLimit(inner, 1000)({"type": "http", "path": path, "headers": []}, receive, send))
        return out[0]["status"]
    assert run([b"a" * 600, b"b" * 600]) == 413 and not seen  # chunked, no header, over the limit
    assert run([b"a" * 600, b"b" * 300]) == 200 and seen
    assert run([b"a" * 5000], path="/not-api") == 200  # only /api/*


# ---------- budget reservation ----------
def call(pid, **kw):
    return llm._call(pid, "sys", [{"role": "user", "content": "hi"}], max_tokens=1500, effort="low", **kw)


def test_reservation_stops_concurrent_calls_from_overshooting(monkeypatch):
    monkeypatch.setenv("LLM_PATIENT_LIMIT_USD", "0.01")  # one call's worst case (1500 tokens x $10/M) already fills it
    fake = Fake(text_resp("a"), text_resp("b"), delay=0.05)
    llm.set_client(fake)

    async def go():
        return await asyncio.gather(call(PID), call(PID), return_exceptions=True)
    a, b = asyncio.run(go())
    assert not isinstance(a, Exception) and isinstance(b, LlmError) and b.status == 429
    assert len(fake.calls) == 1
    assert llm_cost._reserved == {}  # released
    # the same holds for the demo-wide total (total_only calls)
    monkeypatch.delenv("LLM_PATIENT_LIMIT_USD")
    monkeypatch.setenv("LLM_TOTAL_LIMIT_USD", "0.5")
    llm_cost.add_spend("other", 0.49)
    fake2 = Fake(text_resp("a"), text_resp("b"), delay=0.05)
    llm.set_client(fake2)

    async def go2():
        return await asyncio.gather(call("x", total_only=True), call("y", total_only=True), return_exceptions=True)
    r1, r2 = asyncio.run(go2())
    assert sum(isinstance(r, LlmError) for r in (r1, r2)) == 1 and len(fake2.calls) == 1


def test_reservation_released_when_the_call_fails():
    class Boom:
        async def create(self, **kw):
            raise RuntimeError("x")
    llm.set_client(Boom())
    with pytest.raises(RuntimeError):
        asyncio.run(call(PID))
    assert llm_cost._reserved == {}


def test_giant_prompt_is_refused_before_the_client_is_called():
    fake = Fake(text_resp("never"))
    llm.set_client(fake)
    with pytest.raises(LlmError) as e:
        asyncio.run(llm._call(PID, "sys", [{"role": "user", "content": "x" * 2_000_000}], max_tokens=100, effort="low"))
    assert e.value.status == 429 and "too large" in e.value.message and fake.calls == []


# ---------- 2. ongoing course ----------
def it(id_, lane, date, label, title=None, **kw):
    return TimelineItem(id=id_, lane=lane, date=date, label=label, title=title or label, **kw)


SCAN = it("ImagingStudy/pet", "imaging", "2000-04-19", "PET/CT")


def test_course_spanning_the_scan_does_not_say_ended():
    items = [SCAN, it("MedicationRequest/c", "medication", "2000-04-01", "carboplatin", end_date="2000-04-30"),
             it("MedicationRequest/d", "medication", "2000-04-10", "dexamethasone", end_date="2000-04-25")]
    fl = {f.kind: f for f in compute_flags(items)}
    assert fl["chemo"].title == "Chemotherapy ongoing on the day of this scan" and fl["chemo"].days == 0
    assert fl["steroid"].title == "Steroid course ongoing on the day of this scan"
    for f in fl.values():
        assert "ended" not in (f.title + f.detail) and "2000-04-30" not in f.detail and "2000-04-25" not in f.detail
    assert "ongoing on 2000-04-19" in fl["chemo"].detail and f"{fl['chemo'].source_ids}" == "['MedicationRequest/c']"


def test_ongoing_defaults_for_a_custom_rule_without_titleOngoing():
    r = Rule.model_validate({"id": "abx", "appliesTo": ["PET"], "lookFor": "medication", "names": ["cefazolin"],
                             "timing": "ended_before", "windowDays": 10, "title": "Antibiotic ended {days} days before",
                             "why": "{names} ended {date}. May matter."})
    items = [SCAN, it("MedicationRequest/x", "medication", "2000-04-10", "cefazolin", end_date="2000-04-25")]
    f = compute_flags(items, [r])[0]
    assert f.title == "Cefazolin ongoing on the day of this scan" and f.detail == "Cefazolin ongoing on 2000-04-19. May matter."
    assert f.days == 0
    done = [SCAN, it("MedicationRequest/x", "medication", "2000-04-01", "cefazolin", end_date="2000-04-12")]
    assert compute_flags(done, [r])[0].title == "Antibiotic ended 7 days before"  # unchanged for a finished course


def test_andy_four_flags_unchanged():
    items = [SCAN, it("MedicationRequest/c1", "medication", "2000-03-01", "carboplatin", end_date="2000-04-12"),
             it("MedicationRequest/c2", "medication", "2000-03-01", "paclitaxel", end_date="2000-04-12"),
             it("MedicationRequest/d", "medication", "2000-03-01", "dexamethasone", end_date="2000-04-14"),
             it("MedicationRequest/g", "medication", "2000-04-13", "pegfilgrastim", end_date="2000-04-13"),
             it("Observation/glu", "lab", "2000-04-19", "Glucose", value=208.0, unit="mg/dL")]
    assert [(f.kind, f.days) for f in compute_flags(items)] == [("chemo", 7), ("steroid", 5), ("glucose", 0), ("gcsf", 6)]


# ---------- 3. false positives ----------
@pytest.mark.parametrize("label,title", [
    ("Hydrocortisone", "Hydrocortisone 10 MG/ML Topical Cream"),
    ("Dexamethasone", "dexamethasone 1 MG/ML Ophthalmic Solution (eye drops)"),
    ("Prednisolone", "Prednisolone acetate ophthalmic suspension"),
    ("Hydrocortisone", "Hydrocortisone otic solution"),
    ("Dexamethasone", "Dexamethasone nasal spray"),
    ("Fluorouracil", "Fluorouracil 5% cream"),
])
def test_topical_and_other_non_systemic_forms_do_not_fire(label, title):
    items = [SCAN, it("MedicationRequest/x", "medication", "2000-04-15", label, title, end_date="2000-04-16")]
    assert compute_flags(items) == []
    items[1] = items[1].model_copy(update={"title": label + " 4 MG tablet", "label": label})
    assert compute_flags(items) != []  # the systemic form still fires


def test_methotrexate_is_not_a_default_chemo_name():
    items = [SCAN, it("MedicationRequest/m", "medication", "2000-04-15", "methotrexate", end_date="2000-04-16")]
    assert compute_flags(items) == []


def test_names_must_have_three_characters():
    base = {"id": "abc", "appliesTo": ["PET"], "lookFor": "lab", "timing": "around", "windowDays": 1, "title": "t", "why": "w"}
    with pytest.raises(Exception) as e:
        Rule.model_validate({**base, "names": ["cr"]})
    assert "3 to 60" in str(e.value)
    assert Rule.model_validate({**base, "names": ["crp"]}).names == ["crp"]
    r = Rule.model_validate({**base, "names": ["glucose"], "excludeWords": ["Point"]})
    assert r.exclude_words == ["point"]
    items = [SCAN, it("Observation/g", "lab", "2000-04-19", "Glucose", "Glucose point of care", value=1.0, unit="x")]
    assert compute_flags(items, [r]) == []


def test_propose_drops_short_names_and_says_so():
    draft = {"id": "creatinine-before-ct", "appliesTo": ["CT"], "lookFor": "lab", "names": ["creatinine", "cr", "ab"],
             "excludeWords": [], "timing": "around", "windowDays": 30, "threshold": {"op": ">", "value": 1.5, "unit": "mg/dL"},
             "title": "Creatinine {value} {unit}", "why": "May matter.", "note": "Assumed all CTs."}
    rule, note = rules_ai.build_rule(draft)
    assert rule.names == ["creatinine"]
    assert "Dropped names shorter than 3 characters" in note and "'cr'" in note and note.startswith("Assumed all CTs.")
    with pytest.raises(LlmError):
        rules_ai.build_rule({**draft, "names": ["cr"]})  # nothing left -> validation error, 422


# ---------- 4. local host check ----------
@pytest.mark.parametrize("url,ok", [
    ("http://localhost:8090/fhir", True), ("http://127.0.0.1:8090/fhir", True), ("http://localhost-fhir:8090/fhir", True),
    ("http://localhost.evil.com/fhir", False), ("http://127.0.0.1.evil.com/fhir", False), ("https://localhost/fhir", False),
    ("http://localhost@evil.com/fhir", False)])
def test_local_servers_only(monkeypatch, url, ok):
    monkeypatch.setenv("FHIR_BASE", url)
    try:
        if ok:
            importlib.reload(local)
        else:
            with pytest.raises(AssertionError):
                importlib.reload(local)
    finally:
        monkeypatch.delenv("FHIR_BASE")
        importlib.reload(local)
