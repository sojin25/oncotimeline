"""Public mode: Settings API off, limits, expiry, per-IP rate limit, CORS (fake Claude, TestClient)."""
import datetime
import json

import pytest
from fastapi.testclient import TestClient

from app import llm, llm_cost, public
from app.main import app
from tests.test_llm import PID, Fake, env, text_resp  # noqa: F401  (autouse fixture: fake store, tmp data dir)

client = TestClient(app)


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    for k in ("PUBLIC_MODE", "LIVE_UNTIL", "TRUST_PROXY", "PUBLIC_ORIGIN", "LLM_TOTAL_LIMIT_USD"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(public, "limiter", public.RateLimiter())


def post_chat(msg, ip="1.1.1.1", kind="message"):
    r = client.post("/api/chat", json={"screen": "patient", "patientId": PID, "kind": kind, "message": msg, "history": [], "view": {}},
                    headers={"X-Forwarded-For": f"{ip}, 10.0.0.9"})
    return [json.loads(x) for x in r.text.splitlines()]


def err(evs):
    return next((e["message"] for e in evs if e["type"] == "error"), None)


def test_settings_api_is_404_in_public_mode_even_from_localhost(monkeypatch):
    local = TestClient(app, client=("127.0.0.1", 5000))
    monkeypatch.setenv("PUBLIC_MODE", "1")
    for method, path in [("get", "/api/settings"), ("put", "/api/settings"), ("post", "/api/settings/test")]:
        r = getattr(local, method)(path, **({"json": {}} if method != "get" else {}))
        assert r.status_code == 404, (method, path)


def test_public_config_and_total_limit_default(monkeypatch):
    r = client.get("/api/public-config").json()
    assert r == {"publicMode": False, "liveUntil": None, "totalLimitUsd": 60.0}
    monkeypatch.setenv("PUBLIC_MODE", "1")
    monkeypatch.setenv("LIVE_UNTIL", "2026-12-04T18:00:00-06:00")
    r = client.get("/api/public-config").json()
    assert r["publicMode"] is True and r["totalLimitUsd"] == 30.0 and r["liveUntil"] == "2026-12-04T18:00:00-06:00"
    monkeypatch.setenv("LLM_TOTAL_LIMIT_USD", "12")
    assert client.get("/api/public-config").json()["totalLimitUsd"] == 12.0
    assert set(r) == {"publicMode", "liveUntil", "totalLimitUsd"}


def test_total_limit_30_blocks_in_public_mode(monkeypatch):
    monkeypatch.setenv("PUBLIC_MODE", "1")
    fake = Fake(text_resp("x [[ImagingStudy/a]]"))
    llm.set_client(fake)
    llm_cost.add_spend("someone-else", 30.0)
    evs = post_chat("q1")
    assert fake.calls == [] and "budget" in err(evs)
    assert evs[-2]["type"] == "meta" and evs[-1]["type"] == "done"


def test_expiry_refuses_llm_but_serves_cache(monkeypatch):
    llm.set_client(Fake(text_resp("a [[ImagingStudy/a]].")))
    assert err(post_chat("cached q")) is None  # recorded before the end
    past = (datetime.datetime.now(datetime.UTC) - datetime.timedelta(hours=1)).isoformat()
    monkeypatch.setenv("LIVE_UNTIL", past)
    fake = Fake()
    llm.set_client(fake)
    again = post_chat("cached q")
    assert err(again) is None and any(e["type"] == "meta" and e["meta"]["cached"] for e in again)
    evs = post_chat("a new question")
    assert err(evs) == "Live AI has ended for this public demo." and fake.calls == []
    assert evs[-2]["type"] == "meta" and evs[-1]["type"] == "done"
    r = client.post("/api/focus", json={"patientId": PID, "target": {"kind": "item", "itemId": "ImagingStudy/a"}})
    assert r.status_code == 410 and r.json() == {"message": "Live AI has ended for this public demo."}
    monkeypatch.setenv("LIVE_UNTIL", "not a date")  # unreadable -> fail closed
    assert err(post_chat("another")) == "Live AI has ended for this public demo."
    monkeypatch.setenv("LIVE_UNTIL", (datetime.datetime.now(datetime.UTC) + datetime.timedelta(hours=1)).isoformat())
    llm.set_client(Fake(text_resp("b [[ImagingStudy/a]].")))
    assert err(post_chat("fresh after extension")) is None


def test_rate_limit_per_ip_minute_and_cache_hits_free(monkeypatch):
    monkeypatch.setenv("PUBLIC_MODE", "1")
    monkeypatch.setenv("TRUST_PROXY", "1")
    fake = Fake(*[text_resp(f"a{k} [[ImagingStudy/a]].") for k in range(20)])
    llm.set_client(fake)
    for k in range(6):
        assert err(post_chat(f"q{k}")) is None
    assert err(post_chat("q-over")) == "Too many requests from your network. Please try again in a minute."
    assert len(fake.calls) == 6
    for _ in range(10):  # cache hits do not count and are still served at the limit
        assert err(post_chat("q0")) is None
    assert err(post_chat("q-other-ip", ip="2.2.2.2")) is None  # another client is unaffected
    r = client.post("/api/focus", json={"patientId": PID, "target": {"kind": "item", "itemId": "ImagingStudy/a"}},
                    headers={"X-Forwarded-For": "1.1.1.1"})
    assert r.status_code == 429 and r.json()["message"].startswith("Too many requests")


def test_xff_only_trusted_with_trust_proxy(monkeypatch):
    monkeypatch.setenv("PUBLIC_MODE", "1")
    llm.set_client(Fake(*[text_resp(f"a{k} [[ImagingStudy/a]].") for k in range(20)]))
    for k in range(6):  # TRUST_PROXY unset: all requests share request.client.host, whatever the header says
        assert err(post_chat(f"w{k}", ip=f"9.9.9.{k}")) is None
    assert err(post_chat("w-over", ip="8.8.8.8")) is not None


def test_limiter_day_window():
    t = [0.0]
    lim = public.RateLimiter(clock=lambda: t[0])
    ok = 0
    for _ in range(61):
        ok += lim.allow("ip")
        t[0] += 11
    assert ok == 60  # 11 s spacing never trips the minute rule; the 61st in 24 h is refused
    t[0] += 86400
    assert lim.allow("ip")


def test_rate_limit_is_off_outside_public_mode():
    llm.set_client(Fake(*[text_resp(f"a{k} [[ImagingStudy/a]].") for k in range(10)]))
    assert all(err(post_chat(f"n{k}")) is None for k in range(8))


def test_cors_origin(monkeypatch):
    assert public.cors_origins() == public.LOCAL_ORIGINS
    monkeypatch.setenv("PUBLIC_ORIGIN", "https://demo.example.org/")
    assert public.cors_origins() == public.LOCAL_ORIGINS + ["https://demo.example.org"]
    monkeypatch.setenv("PUBLIC_ORIGIN", "*")
    assert public.cors_origins() == public.LOCAL_ORIGINS
    assert any(m.cls.__name__ == "CORSMiddleware" for m in app.user_middleware)


def test_no_keys_in_public_responses(monkeypatch):
    monkeypatch.setenv("PUBLIC_MODE", "1")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-secret-xyz")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-openai-secret-xyz")
    llm.set_client(Fake(text_resp("a [[ImagingStudy/a]].")))
    bodies = [client.get("/api/public-config").text, client.get(f"/api/llm/status?patientId={PID}").text,
              client.get("/api/settings").text, "\n".join(map(json.dumps, post_chat("leak?")))]
    assert not any("secret-xyz" in b or "sk-ant" in b for b in bodies)
