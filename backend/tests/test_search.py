"""Cross-patient search (records/contracts/search.md) with a fake LLM and a fake FHIR search: no paid calls."""
import json
from types import SimpleNamespace as NS

import pytest
from fastapi.testclient import TestClient

from app import demokey, llm, llm_cost, providers, public, search, store
from app.main import app
from app.models import PatientSummary
from tests.test_llm import Fake, env, text_resp, usage  # noqa: F401  (autouse fixture: tmp data dir, fake store)

client = TestClient(app)
MSG = "Patients with lung cancer who had a PET/CT"


def summ(pid):
    return PatientSummary(id=pid, name=pid, source="siim", has_images=False, main_diagnosis=None, image_kinds=[],
                          report_count=0, study_count=0, gender=None, birth_date=None, has_clinical=False)


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    for k in ("PUBLIC_MODE", "LIVE_UNTIL", "TRUST_PROXY"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(public, "limiter", public.RateLimiter())
    ran: list = []

    async def run(rtype, params):
        ran.append((rtype, params))
        if rtype == "Condition":
            return [{"resourceType": "Condition", "subject": {"reference": "Patient/siimandy"}, "onsetDateTime": "2000-01-28",
                     "code": {"text": "Lung cancer NOS"}}], False
        return [{"resourceType": "ImagingStudy", "subject": {"reference": "Patient/siimandy"}, "started": "2000-04-19",
                 "series": [{"modality": {"coding": [{"code": "PT"}]}}, {"modality": {"coding": [{"code": "CT"}]}}]}], False

    async def lst():
        return [summ("siimandy"), summ("siimjoe")]

    monkeypatch.setattr(search, "run_search", run)
    monkeypatch.setattr(store, "list_patients", lst)
    return ran


def tool(i, rtype, params):
    return NS(type="tool_use", id=f"t{i}", name="search_fhir", input={"resourceType": rtype, "params": params})


def tool_resp(*uses):
    return NS(content=list(uses), stop_reason="tool_use", usage=usage())


def final(answer="1 patient matches.", matches=None):
    m = [{"patientId": "siimandy", "reason": "Lung cancer NOS · PT+CT"}] if matches is None else matches
    return text_resp(json.dumps({"answer": answer, "matches": m}))


def p(name, value):
    return {"name": name, "value": value}


def post(msg=MSG, ip="1.1.1.1"):
    return client.post("/api/search", json={"message": msg}, headers={"X-Forwarded-For": ip})


def happy():
    return Fake(tool_resp(tool(1, "Condition", [p("code:text", "lung,adeno")]), tool(2, "ImagingStudy", [p("modality", "PT")])),
                final())


# ---------- validation ----------
@pytest.mark.parametrize("args,frag", [
    ({"resourceType": "Practitioner", "params": []}, "resourceType"),
    ({"resourceType": "Condition", "params": [p("subject", "Patient/x")]}, "not allowed"),
    ({"resourceType": "Condition", "params": [p("_include", "Condition:subject")]}, "not allowed"),
    ({"resourceType": "Condition", "params": [p("_revinclude", "x")]}, "not allowed"),
    ({"resourceType": "Condition", "params": [p("_has", "x")]}, "not allowed"),
    ({"resourceType": "Condition", "params": [p("_count", "5000")]}, "not allowed"),
    ({"resourceType": "Condition", "params": [p("code:text", "http://evil.example/x")]}, "Bad value"),
    ({"resourceType": "Condition", "params": [p("code:text", "a&_include=b")]}, "Bad value"),
    ({"resourceType": "ImagingStudy", "params": [p("started", "last year")]}, "date"),
    ({"resourceType": "Patient", "params": [p("gender", "robot")]}, "one of"),
    ({"resourceType": "Condition", "params": [p("code", str(i)) for i in range(7)]}, "At most"),
    ({"resourceType": "Condition", "params": "code:text=lung"}, "list"),
    ("Condition?code:text=lung", "object"),
])
def test_validate_rejects(args, frag):
    with pytest.raises(search.Rejected, match=frag):
        search.validate(args)


def test_validate_accepts_and_query_string():
    rtype, params = search.validate({"resourceType": "Condition", "params": [p("code:text", "lung,adeno"), p("onset-date", "ge2000-01-01")]})
    assert rtype == "Condition"
    assert search.query_string(rtype, params) == "Condition?code:text=lung,adeno&onset-date=ge2000-01-01&_count=200"
    assert search.query_string("Condition", [("code:text", "Malignant neoplasm")]) == "Condition?code:text=Malignant%20neoplasm&_count=200"


def test_rejected_call_is_not_run_and_llm_is_told(fresh):
    fake = Fake(tool_resp(tool(1, "Condition", [p("_include", "x")])), final("Nobody.", []))
    llm.set_client(fake)
    r = post()
    assert r.status_code == 200 and r.json()["queries"] == [] and fresh == []
    sent = fake.calls[1]["messages"][-1]["content"][0]
    assert sent["type"] == "tool_result" and sent["tool_use_id"] == "t1" and sent["content"].startswith("rejected, not run")


def test_more_than_six_searches_not_executed(fresh):
    uses = [tool(i, "Condition", [p("code:text", f"x{i}")]) for i in range(8)]
    fake = Fake(tool_resp(*uses), final("Done.", []))
    llm.set_client(fake)
    body = post().json()
    assert len(fresh) == 6 and len(body["queries"]) == 6
    results = fake.calls[1]["messages"][-1]["content"]
    assert len(results) == 8 and all(x["content"].startswith("rejected") for x in results[6:])


# ---------- happy path, ids, cache, recording, cost ----------
def test_happy_path_shape_and_tool_table(fresh):
    fake = happy()
    llm.set_client(fake)
    r = post()
    assert r.status_code == 200
    b = r.json()
    assert b["answer"] == "1 patient matches." and b["total"] == 1
    assert b["matches"] == [{"patientId": "siimandy", "reason": "Lung cancer NOS · PT+CT"}]
    assert b["queries"] == ["Condition?code:text=lung,adeno&_count=200", "ImagingStudy?modality=PT&_count=200"]
    assert b["meta"]["cached"] is False and b["meta"]["costUsd"] > 0
    table = "\n".join(x["content"] for x in fake.calls[1]["messages"][-1]["content"])
    assert "siimandy | 1 | Lung cancer NOS (2000-01-28)" in table and "Imaging CT+PT (2000-04-19)" in table
    assert fake.calls[0]["tools"][0]["name"] == "search_fhir" and "Condition" in fresh[0]


def test_invented_and_unknown_ids_and_duplicates_dropped():
    llm.set_client(Fake(tool_resp(tool(1, "Condition", [p("code:text", "lung")])),
                        final("Two.", [{"patientId": "siimandy", "reason": "ok"}, {"patientId": "ghost", "reason": "invented"},
                                       {"patientId": "siimandy", "reason": "dup"}])))
    b = post().json()
    assert [m["patientId"] for m in b["matches"]] == ["siimandy"] and b["total"] == 1


def test_id_seen_in_search_but_not_in_patient_list_dropped(monkeypatch):
    async def lst():
        return [summ("siimjoe")]
    monkeypatch.setattr(store, "list_patients", lst)
    llm.set_client(happy())
    assert post().json()["matches"] == []


def test_cache_hit_is_free_and_recorded(tmp_path):
    fake = happy()
    llm.set_client(fake)
    first = post().json()
    n = len(fake.calls)
    again = post("  patients WITH lung cancer who had a pet/ct ").json()
    assert len(fake.calls) == n
    assert again["meta"]["cached"] is True and again["meta"]["costUsd"] == 0
    assert again["answer"] == first["answer"] and again["queries"] == first["queries"] and again["matches"] == first["matches"]
    key = demokey.search_key(MSG)
    assert key == demokey.search_key("  patients WITH lung cancer who had a pet/ct ") and len(key) == 16
    f = tmp_path / "recorded" / "search" / f"{key}.json"
    rec = json.loads(f.read_text())
    assert rec["message"] == MSG and rec["response"]["matches"] == first["matches"] and "meta" not in rec["response"]


def test_cost_counts_only_in_total_not_patient_limit(monkeypatch):
    monkeypatch.setenv("LLM_PATIENT_LIMIT_USD", "0.0000001")  # would block a per-patient check
    llm.set_client(happy())
    r = post()
    assert r.status_code == 200
    _, total = llm_cost.spent("")
    assert total == pytest.approx(r.json()["meta"]["costUsd"], rel=1e-3) and total > 0
    monkeypatch.setenv("LLM_TOTAL_LIMIT_USD", "0.0001")
    llm.set_client(happy())
    r2 = post("another question")
    assert r2.status_code == 429 and "budget" in r2.json()["message"]


# ---------- errors ----------
def test_not_configured_and_validation_422(monkeypatch):
    monkeypatch.setattr(llm, "get_client", lambda: None)
    assert post().status_code == 503
    assert client.post("/api/search", json={"message": "   "}).status_code == 422
    assert client.post("/api/search", json={"message": "x" * 501}).status_code == 422


def test_bad_final_answer_is_502():
    llm.set_client(Fake(text_resp("no json here"), text_resp("still no json")))
    r = post()
    assert r.status_code == 502 and "message" in r.json()


# ---------- public gate ----------
def test_public_gate_expired_and_rate_limit(monkeypatch):
    llm.set_client(Fake(happy().responses[0], final(), happy().responses[0], final(), final(), final(), final(), final(), final(), final()))
    monkeypatch.setenv("LIVE_UNTIL", "2000-01-01T00:00:00+00:00")
    r = post()
    assert r.status_code == 410 and r.json()["message"] == public.ENDED
    monkeypatch.delenv("LIVE_UNTIL")
    monkeypatch.setenv("PUBLIC_MODE", "1")
    monkeypatch.setattr(public, "limiter", public.RateLimiter(per_minute=1))
    assert post("q one", ip="9.9.9.9").status_code == 200
    r = post("q two", ip="9.9.9.9")
    assert r.status_code == 429 and r.json()["message"] == public.TOO_MANY


def test_cache_hit_bypasses_expired_gate(monkeypatch):
    llm.set_client(happy())
    assert post().status_code == 200
    monkeypatch.setenv("LIVE_UNTIL", "2000-01-01T00:00:00+00:00")
    r = post()
    assert r.status_code == 200 and r.json()["meta"]["cached"] is True


# ---------- provider translation of tool turns ----------
def test_openai_translation_of_tool_turns():
    msgs = [{"role": "user", "content": "q"},
            {"role": "assistant", "content": [{"type": "text", "text": "ok"},
                                              {"type": "tool_use", "id": "c1", "name": "search_fhir", "input": {"resourceType": "Condition", "params": []}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "c1", "content": "table"}]}]
    out = providers.to_chat_messages("SYS", msgs)
    assert out[0]["role"] == "system" and out[1] == {"role": "user", "content": "q"}
    assert out[2]["role"] == "assistant" and out[2]["content"] == "ok"
    assert out[2]["tool_calls"][0] == {"id": "c1", "type": "function", "function": {"name": "search_fhir", "arguments": json.dumps({"resourceType": "Condition", "params": []})}}
    assert out[3] == {"role": "tool", "tool_call_id": "c1", "content": "table"}


def test_summarize_table_caps_and_truncation_flag():
    res = [{"resourceType": "Observation", "subject": {"reference": f"Patient/p{i}"}, "code": {"text": "Glucose"},
            "effectiveDateTime": "2001-01-01T00:00:00Z", "valueQuantity": {"value": 5.5, "unit": "mmol/L"}} for i in range(70)]
    text, ids = search.summarize("Observation", res, True)
    assert "TRUNCATED" in text and len(ids) == 70 and "more patients not shown" in text
    assert text.count("\n") == search.MAX_ROWS + 1


def test_duplicate_search_is_refused_and_not_counted(fresh):
    same = [p("code:text", "lung")]
    fake = Fake(tool_resp(tool(1, "Condition", same), tool(2, "Condition", same)), final())
    llm.set_client(fake)
    b = post().json()
    assert len(fresh) == 1 and len(b["queries"]) == 1
    assert fake.calls[1]["messages"][-1]["content"][1]["content"].startswith("rejected, not run: You already ran")
