"""Reading rules: schema, engine parity, store, API (local / public), propose (fake client), export layout, MCP tool functions."""
import asyncio
import json
from types import SimpleNamespace as NS

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from pydantic.alias_generators import to_camel

from app import demokey, export_demo, llm, llm_cost, mcp_server, rules, rules_ai, settings, store
from app.flags import compute_flags
from app.llm_models import RuleProposeRequest
from app.main import app
from app.models import PatientSummary, PatientTimeline, Rule, TimelineItem

LOCAL = TestClient(app, client=("127.0.0.1", 5000))
REMOTE = TestClient(app, client=("203.0.113.9", 5000))

SCAN = "2000-04-19"


def summ(pid, name):
    return PatientSummary(id=pid, name=name, source="siim", has_images=True, main_diagnosis=None, image_kinds=[],
                          report_count=0, study_count=1, gender=None, birth_date=None, has_clinical=True)


def it(id_, lane, date, label, title=None, **kw):
    return TimelineItem(id=id_, lane=lane, date=date, label=label, title=title or label, **kw)


ANDY = [it("ImagingStudy/pet", "imaging", SCAN, "PET/CT"),
        it("MedicationRequest/c1", "medication", "2000-03-01", "carboplatin", end_date="2000-04-12"),
        it("MedicationRequest/c2", "medication", "2000-03-01", "paclitaxel", end_date="2000-04-12"),
        it("MedicationRequest/d", "medication", "2000-03-01", "dexamethasone", end_date="2000-04-14"),
        it("MedicationRequest/g", "medication", "2000-04-13", "pegfilgrastim", end_date="2000-04-13"),
        it("Observation/glu", "lab", SCAN, "Glucose", "Glucose [Mass/volume] in Blood", value=208.0, unit="mg/dL"),
        it("DiagnosticReport/bx", "pathology", "2000-03-06", "Biopsy", "Skin shave biopsy")]
JOE = [it("ImagingStudy/ct", "imaging", "2001-05-10", "CT"),
       it("Observation/cr", "lab", "2001-05-01", "Creatinine", "Creatinine [Mass/volume] in Serum", value=1.8, unit="mg/dL"),
       it("Observation/cr2", "lab", "2001-03-01", "Creatinine", "Creatinine [Mass/volume] in Serum", value=1.9, unit="mg/dL")]
TLS = {"andy": PatientTimeline(patient=summ("andy", "Andy"), items=ANDY),
       "joe": PatientTimeline(patient=summ("joe", "Joe"), items=JOE)}

CREATININE = {"id": "creatinine-before-ct", "appliesTo": ["CT"], "lookFor": "lab", "names": ["creatinine"], "timing": "around",
              "windowDays": 30, "threshold": {"op": ">", "value": 1.5, "unit": "mg/dL"},
              "title": "Creatinine {value} {unit} {days} days from this CT", "why": "Creatinine on {date}. Kidney function may matter for contrast.",
              "note": "Assumed every CT may be given with contrast."}


def rule(**kw) -> Rule:
    base = {k: v for k, v in CREATININE.items() if k != "note"}
    return Rule.model_validate({**base, **{to_camel(k): v for k, v in kw.items()}})


def usage():
    return NS(input_tokens=1000, output_tokens=300, cache_creation_input_tokens=0, cache_read_input_tokens=0)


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
    monkeypatch.setattr(llm_cost, "DATA", tmp_path / "llm")
    monkeypatch.setattr(settings, "SETTINGS_FILE", tmp_path / "settings.json")
    monkeypatch.setattr(rules, "USER_FILE", tmp_path / "rules.json")
    for n in ("PUBLIC_MODE", "LIVE_UNTIL", "LLM_PROVIDER", "LLM_NOTE_MODEL", "LLM_BASE_URL", "OPENAI_API_KEY", "LLM_COMPAT_API_KEY",
              "LLM_TOTAL_LIMIT_USD"):
        monkeypatch.delenv(n, raising=False)
    monkeypatch.setenv("LLM_MODEL", "claude-sonnet-5-5")

    async def list_patients():
        return [TLS[k].patient for k in TLS]

    async def get_timeline(pid):
        tl = TLS.get(pid)
        if tl:
            tl.flags = compute_flags(tl.items)
        return tl

    monkeypatch.setattr(store, "list_patients", list_patients)
    monkeypatch.setattr(store, "get_timeline", get_timeline)
    yield
    llm.set_client(None)


# ---------- schema ----------
@pytest.mark.parametrize("patch,needle", [
    ({"id": "AB"}, "id"),
    ({"id": "Has Space"}, "id"),
    ({"title": "Gap of {weeks} weeks"}, "unknown placeholder"),
    ({"why": "Stray { brace"}, "brace"),
    ({"timing": "sometime"}, "timing"),
    ({"names": []}, "names are required"),
    ({"look_for": "medication", "threshold": None, "names": []}, "names are required"),
    ({"look_for": "medication"}, "threshold is only for lookFor = lab"),
    ({"title": "x" * 121}, "title"),
    ({"why": "x" * 301}, "why"),
    ({"window_days": 4000}, "window"),
    ({"applies_to": []}, "applies"),
    ({"applies_to": ["Ultrasound"]}, "applies"),
])
def test_rule_schema_rejects(patch, needle):
    with pytest.raises(ValidationError) as e:
        rule(**patch)
    assert needle.lower() in str(e.value).lower()


def test_rule_schema_accepts_and_normalises_names():
    r = rule(names=[" Creatinine ", "creatinine", "CREAT"])
    assert r.names == ["creatinine", "creat"]
    assert rule(look_for="pathology", threshold=None, names=[]).names == []


# ---------- engine ----------
def test_default_rules_parity_for_andy():
    fl = compute_flags(ANDY)
    assert [(f.kind, f.days) for f in fl] == [("chemo", 7), ("steroid", 5), ("glucose", 0), ("gcsf", 6)]
    assert all(f.id == f"ImagingStudy/pet:{f.kind}" and f.item_id == "ImagingStudy/pet" for f in fl)
    assert fl[0].title == "Chemotherapy ended 7 days before this scan"
    assert fl[0].detail.startswith("Carboplatin, Paclitaxel ended 2000-04-12.")
    assert fl[2].title == "Glucose 208 mg/dL on 2000-04-19"
    ids = {i.id for i in ANDY}
    assert all(s in ids for f in fl for s in f.source_ids)
    assert len(rules.all_rules()) == 7 and all(r.builtin for r in rules.all_rules())


def test_names_match_word_starts_only():
    items = [it("ImagingStudy/p", "imaging", SCAN, "PET"), it("MedicationRequest/x", "medication", "2000-04-10", "Carboplatin XR")]
    assert [f.kind for f in compute_flags(items, [rule(look_for="medication", threshold=None, names=["carbo"], applies_to=["PET"])])] == ["creatinine-before-ct"]
    assert compute_flags(items, [rule(look_for="medication", threshold=None, names=["platin"], applies_to=["PET"])]) == []


def test_disable_a_rule_removes_its_flag():
    assert "chemo" in {f.kind for f in compute_flags(ANDY)}
    rules.set_enabled("chemo", False)
    assert "chemo" not in {f.kind for f in compute_flags(ANDY)}
    assert {f.kind for f in compute_flags(ANDY)} == {"steroid", "glucose", "gcsf"}
    assert next(r for r in rules.all_rules() if r.id == "chemo").enabled is False
    rules.set_enabled("chemo", True)
    assert "chemo" in {f.kind for f in compute_flags(ANDY)}


def test_custom_rule_adds_a_flag_and_threshold_and_unit_are_respected():
    r = rule(window_days=30)
    assert [f.kind for f in compute_flags(JOE, [r])] == ["creatinine-before-ct"]
    f = compute_flags(JOE, [r])[0]
    assert f.days == 9 and f.title == "Creatinine 1.8 mg/dL 9 days from this CT" and f.source_ids == ["Observation/cr"]
    assert compute_flags(JOE, [rule(window_days=30, threshold={"op": ">", "value": 2.0, "unit": "mg/dL"})]) == []
    assert compute_flags(JOE, [rule(window_days=30, threshold={"op": ">", "value": 1.5, "unit": "umol/L"})]) == []  # other unit
    assert compute_flags(JOE, [rule(window_days=5)]) == []  # outside the window
    assert compute_flags(ANDY, [r]) == []  # a PET/CT is not a "CT" study
    rules.add_rule(r)
    assert "creatinine-before-ct" in {f.kind for f in compute_flags(JOE)}


def test_events_after_a_scan_are_ignored_for_before_timings():
    items = [it("ImagingStudy/p", "imaging", SCAN, "PET"), it("MedicationRequest/x", "medication", "2000-04-25", "carboplatin")]
    assert compute_flags(items) == []


# ---------- API ----------
def test_get_rules_can_edit_only_from_here_and_not_in_public_mode(monkeypatch):
    d = LOCAL.get("/api/rules").json()
    assert d["canEdit"] is True and len(d["rules"]) == 7 and d["rules"][0]["appliesTo"] == ["PET"]
    assert REMOTE.get("/api/rules").json()["canEdit"] is False
    monkeypatch.setenv("PUBLIC_MODE", "1")
    assert LOCAL.get("/api/rules").json()["canEdit"] is False


def test_write_routes_404_in_public_mode_and_403_from_elsewhere(monkeypatch):
    body = {"rule": {**{k: v for k, v in CREATININE.items() if k != "note"}}}
    assert REMOTE.post("/api/rules", json=body).status_code == 403
    assert REMOTE.patch("/api/rules/chemo", json={"enabled": False}).status_code == 403
    assert REMOTE.delete("/api/rules/chemo").status_code == 403
    monkeypatch.setenv("PUBLIC_MODE", "1")
    assert LOCAL.post("/api/rules", json=body).status_code == 404
    assert LOCAL.patch("/api/rules/chemo", json={"enabled": False}).status_code == 404
    assert LOCAL.delete("/api/rules/creatinine-before-ct").status_code == 404
    assert not rules.USER_FILE.exists()


def test_save_switch_delete_cycle_and_builtin_cannot_be_deleted():
    body = {"rule": {k: v for k, v in CREATININE.items() if k != "note"}}
    r = LOCAL.post("/api/rules", json=body)
    assert r.status_code == 200 and r.json()["builtin"] is False and r.json()["createdAt"]
    assert LOCAL.post("/api/rules", json=body).status_code == 409
    assert LOCAL.patch("/api/rules/creatinine-before-ct", json={"enabled": False}).json()["enabled"] is False
    assert LOCAL.patch("/api/rules/chemo", json={"enabled": False}).json()["enabled"] is False
    ids = {x["id"]: x["enabled"] for x in LOCAL.get("/api/rules").json()["rules"]}
    assert ids["chemo"] is False and ids["creatinine-before-ct"] is False and len(ids) == 8
    assert LOCAL.delete("/api/rules/chemo").status_code == 400
    assert LOCAL.delete("/api/rules/creatinine-before-ct").status_code == 204
    assert LOCAL.delete("/api/rules/nope-rule").status_code == 404
    assert len(LOCAL.get("/api/rules").json()["rules"]) == 7
    bad = LOCAL.post("/api/rules", json={"rule": {**body["rule"], "title": "{oops}"}})
    assert bad.status_code == 422 and "placeholder" in bad.json()["message"]


def test_rules_test_endpoint_counts_and_hits():
    r = LOCAL.post("/api/rules/test", json={"rule": {k: v for k, v in CREATININE.items() if k != "note"} | {"windowDays": 30}})
    d = r.json()
    assert r.status_code == 200 and d["patientsChecked"] == 2 and d["scansChecked"] == 1 and d["hitCount"] == 1
    assert d["patientsHit"] == 1 and d["truncated"] is False
    h = d["hits"][0]
    assert (h["patientId"], h["itemId"], h["scanLabel"], h["days"]) == ("joe", "ImagingStudy/ct", "CT 2001-05-10", 9)


def test_rule_test_truncates_hits_at_50(monkeypatch):
    many = {f"p{i}": PatientTimeline(patient=summ(f"p{i}", f"P{i}"), items=JOE) for i in range(60)}

    async def lp():
        return [t.patient for t in many.values()]

    async def gt(pid):
        return many[pid]

    monkeypatch.setattr(store, "list_patients", lp)
    monkeypatch.setattr(store, "get_timeline", gt)
    d = asyncio.run(rules.run_test(rule(window_days=30)))
    assert d.hit_count == 60 and len(d.hits) == 50 and d.truncated and d.patients_hit == 60


# ---------- propose (fake client) ----------
def propose(msg="Before a contrast CT, flag creatinine above 1.5 mg/dL in the last 30 days", **kw):
    return LOCAL.post("/api/rules/propose", json={"message": msg}, **kw)


def test_propose_validates_tests_records_and_caches():
    fake = Fake(text_resp(json.dumps(CREATININE)))
    llm.set_client(fake)
    r = propose()
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["rule"]["id"] == "creatinine-before-ct" and d["rule"]["enabled"] and not d["rule"]["builtin"]
    assert d["rule"]["createdBy"] == "chat" and d["rule"]["createdAt"] and d["note"] == CREATININE["note"]
    assert d["test"]["hitCount"] == 1 and d["test"]["hits"][0]["patientId"] == "joe"
    assert d["meta"]["cached"] is False and d["meta"]["costUsd"] > 0
    assert not rules.USER_FILE.exists()  # never saved by propose
    k = demokey.rules_key("Before a contrast CT, flag creatinine above 1.5 mg/dL in the last 30 days")
    assert k == demokey.search_key("  BEFORE a contrast CT, flag creatinine above 1.5 mg/dL in the last 30 days ")
    rec = json.loads((llm_cost.DATA / "recorded" / "rules" / f"{k}.json").read_text())
    assert rec["key"] == k and rec["response"]["rule"]["id"] == "creatinine-before-ct" and "meta" not in rec["response"]
    assert "json_schema" in json.dumps(fake.calls[0]["output_config"])
    r2 = propose()
    assert r2.json()["meta"]["cached"] is True and len(fake.calls) == 1


def test_propose_repairs_id_collision_and_forces_server_fields():
    draft = {**CREATININE, "id": "chemo", "enabled": False, "builtin": True, "createdBy": "builtin"}
    llm.set_client(Fake(text_resp(json.dumps(draft))))
    d = propose("anything").json()
    assert d["rule"]["id"] == "chemo-2" and d["rule"]["enabled"] is True and d["rule"]["builtin"] is False
    assert d["rule"]["createdBy"] == "chat"
    rules.add_rule(Rule.model_validate({**d["rule"]}))
    assert rules.unique_id("chemo") == "chemo-3"


def test_propose_invalid_draft_is_422_and_not_cached():
    bad = {**CREATININE, "title": "Gap {weeks}"}
    fake = Fake(text_resp(json.dumps(bad)), text_resp(json.dumps(CREATININE)))
    llm.set_client(fake)
    r = propose("x one")
    assert r.status_code == 422 and "placeholder" in r.json()["message"]
    assert propose("x one").status_code == 200 and len(fake.calls) == 2
    assert propose("x two").status_code in (200, 500, 502)  # fake exhausted: clean error shape, not a crash


def test_propose_public_gate_and_total_budget(monkeypatch):
    monkeypatch.setenv("LLM_TOTAL_LIMIT_USD", "0.0001")
    llm_cost.add_spend("somebody", 1.0)
    llm.set_client(Fake(text_resp(json.dumps(CREATININE))))
    r = propose("budget")
    assert r.status_code == 429


def test_propose_not_configured(monkeypatch):
    monkeypatch.setattr(llm, "get_client", lambda: None)
    assert propose("nothing").status_code == 503
    assert LOCAL.post("/api/rules/propose", json={"message": ""}).status_code == 422
    assert LOCAL.post("/api/rules/propose", json={"message": "x" * 501}).status_code == 422


# ---------- export layout ----------
def test_export_writes_rules_json_and_recorded_proposals(tmp_path):
    llm.set_client(Fake(text_resp(json.dumps(CREATININE))))
    propose("Before a contrast CT, flag creatinine above 1.5 mg/dL in the last 30 days")

    async def go():
        return await export_demo.export(tmp_path / "out", [])
    stats = asyncio.run(go())
    root = tmp_path / "out" / "demo-data"
    d = json.loads((root / "rules.json").read_text())
    assert d["canEdit"] is False and len(d["rules"]) == 7 and d["rules"][0]["id"] == "chemo"
    k = demokey.rules_key("Before a contrast CT, flag creatinine above 1.5 mg/dL in the last 30 days")
    rec = json.loads((root / "llm" / "rules" / f"{k}.json").read_text())
    assert rec["rule"]["id"] == "creatinine-before-ct" and rec["test"]["hitCount"] == 1 and rec["meta"]["cached"] is True
    assert stats["rules"] == 1
    assert json.loads((root / "manifest.json").read_text())["rules"][k].startswith("rule: ")


# ---------- MCP tool functions (same functions as the API) ----------
def test_mcp_tools():
    assert [r["id"] for r in asyncio.run(mcp_server.list_rules())][:2] == ["chemo", "steroid"]
    fl = asyncio.run(mcp_server.get_reading_flags("andy"))
    assert [f["kind"] for f in fl] == ["chemo", "steroid", "glucose", "gcsf"]
    with pytest.raises(ValueError):
        asyncio.run(mcp_server.get_reading_flags("nobody"))
    body = {k: v for k, v in CREATININE.items() if k != "note"}
    with pytest.raises(ValueError):
        asyncio.run(mcp_server.save_rule(body, False))
    assert not rules.USER_FILE.exists()
    assert asyncio.run(mcp_server.save_rule(body, True))["id"] == "creatinine-before-ct"
    assert asyncio.run(mcp_server.test_rule(body))["scansChecked"] == 1
    assert asyncio.run(mcp_server.set_rule_enabled("creatinine-before-ct", False))["enabled"] is False
    assert [p["id"] for p in asyncio.run(mcp_server.list_patients())] == ["andy", "joe"]
