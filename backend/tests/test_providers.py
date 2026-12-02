"""Provider layer + settings API tests (F-90-F-93). Fake clients only; reuses the helpers and the autouse `env` fixture of test_llm."""
import asyncio
import json
from types import SimpleNamespace as NS

import httpx
import openai
import pytest
from fastapi.testclient import TestClient
from test_llm import PID, Fake, env, run_chat, text_resp, types, usage  # noqa: F401

from app import llm, llm_cost, providers, settings

KEY = "sk-ant-SECRETSECRET1234"
LOCAL = ("127.0.0.1", 50000)


def api_client(host=LOCAL):
    return TestClient(__import__("app.main", fromlist=["app"]).app, client=host)


@pytest.fixture(autouse=True)
def _no_real_keys(monkeypatch):
    """The main checkout has a real .env (loaded into os.environ at import); tests must not see its keys."""
    for n in ("ANTHROPIC_API_KEY", "OPENAI_API_KEY", "LLM_COMPAT_API_KEY", "LLM_PROVIDER", "LLM_MODEL",
              "LLM_NOTE_MODEL", "LLM_BASE_URL"):
        monkeypatch.delenv(n, raising=False)


def use_settings(**kw):
    base = {"provider": "openai_compatible", "main_model": "qwen3.5-9b-q8-local:latest",
            "note_model": "qwen3.5-9b-q8-local:latest", "base_url": "http://localhost:11434/v1",
            "api_key": None, "api_key_set": False}
    settings.save(settings.apply_update(settings.active(), **(base | kw)))


# ---------- settings store ----------
def test_settings_precedence_and_masking(monkeypatch):
    for n in ("LLM_MODEL", "ANTHROPIC_API_KEY"):
        monkeypatch.delenv(n, raising=False)
    a = settings.active()
    assert (a.provider, a.main_model, a.note_model, a.source, a.keys) == (
        "anthropic", "claude-sonnet-5-5", "claude-haiku-5-5", "default", {})
    monkeypatch.setenv("LLM_PROVIDER", "openai")
    monkeypatch.setenv("LLM_MODEL", "gpt-5")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-envenvenvenv9999")
    a = settings.active()
    assert (a.provider, a.main_model, a.source, a.key) == ("openai", "gpt-5", "env", "sk-envenvenvenv9999")
    use_settings(main_model="qwen", note_model="qwen2")
    a = settings.active()  # the file wins over env
    assert (a.provider, a.main_model, a.note_model, a.base_url, a.source) == (
        "openai_compatible", "qwen", "qwen2", "http://localhost:11434/v1", "settings")
    assert a.on_prem and a.keys["openai"] == "sk-envenvenvenv9999"  # env key still fills in where the file has none
    assert "sk-envenv" not in settings.SETTINGS_FILE.read_text()  # env keys are not copied into the file
    assert settings.mask(KEY) == "sk-…1234" and settings.mask("short") == "…" and settings.mask(None) is None


def test_put_get_roundtrip_never_leaks_key(caplog):
    c = api_client()
    body = {"provider": "anthropic", "mainModel": "claude-opus-5-5", "noteModel": "claude-haiku-5-5", "apiKey": KEY}
    r = c.put("/api/settings", json=body)
    assert r.status_code == 200 and KEY not in r.text
    g = c.get("/api/settings")
    assert KEY not in g.text and g.json()["keys"] == {"anthropic": "sk-…1234", "openai": None, "compatible": None}
    j = g.json()
    assert (j["provider"], j["mainModel"], j["source"], j["onPrem"]) == ("anthropic", "claude-opus-5-5", "settings", False)
    assert set(j["suggestedModels"]) == {"anthropic", "openai", "openai_compatible"}
    assert oct(settings.SETTINGS_FILE.stat().st_mode & 0o777) == "0o600"
    assert KEY not in caplog.text
    # apiKey not sent = unchanged; "" = delete
    c.put("/api/settings", json={k: v for k, v in body.items() if k != "apiKey"} | {"mainModel": "claude-sonnet-5-5"})
    assert c.get("/api/settings").json()["keys"]["anthropic"] == "sk-…1234"
    c.put("/api/settings", json=body | {"apiKey": ""})
    assert c.get("/api/settings").json()["keys"]["anthropic"] is None


def test_settings_api_is_localhost_only():
    c = api_client(("203.0.113.9", 1234))
    body = {"provider": "anthropic", "mainModel": "m", "noteModel": "n"}
    assert c.get("/api/settings").status_code == 403
    assert c.put("/api/settings", json=body).status_code == 403
    assert c.post("/api/settings/test", json=body).status_code == 403
    assert api_client(("::1", 1)).get("/api/settings").status_code == 200
    assert api_client(("testclient", 1)).get("/api/settings").status_code == 403
    assert not settings.SETTINGS_FILE.exists()


def test_update_validation():
    c = api_client()
    base = {"provider": "openai_compatible", "mainModel": "m", "noteModel": "n"}
    assert c.put("/api/settings", json=base).status_code == 422
    assert c.put("/api/settings", json=base | {"baseUrl": "ftp://x"}).status_code == 422
    assert c.put("/api/settings", json=base | {"provider": "nope", "baseUrl": "http://x"}).status_code == 422
    assert c.put("/api/settings", json=base | {"provider": "openai", "mainModel": " "}).status_code == 422
    assert c.put("/api/settings", json=base | {"baseUrl": "http://localhost:11434/v1"}).status_code == 200


def test_settings_test_endpoint_no_leak(monkeypatch):
    class Ok:
        async def create(self, **kw):
            assert kw["max_tokens"] <= 20
            return text_resp("ok")

    monkeypatch.setattr(providers, "build_client", lambda a: Ok())
    body = {"provider": "anthropic", "mainModel": "claude-sonnet-5-5", "noteModel": "x", "apiKey": KEY}
    r = api_client().post("/api/settings/test", json=body).json()
    assert r["ok"] is True and isinstance(r["latencyMs"], int)

    class Bad:
        async def create(self, **kw):
            raise openai.AuthenticationError(f"Incorrect API key {KEY}", response=httpx.Response(
                401, request=httpx.Request("POST", "http://x")), body=None)
    monkeypatch.setattr(providers, "build_client", lambda a: Bad())
    r = api_client().post("/api/settings/test", json=body)
    assert r.json() == {"ok": False, "message": "The server rejected the API key.", "latencyMs": None} and KEY not in r.text
    assert not settings.SETTINGS_FILE.exists()  # testing does not save
    monkeypatch.undo()
    r = api_client().post("/api/settings/test", json={"provider": "openai", "mainModel": "gpt-5", "noteModel": "n"}).json()
    assert r["ok"] is False and "key" in r["message"].lower()


# ---------- OpenAI client translation ----------
class FakeSdk:
    """Stands in for openai.AsyncOpenAI: .chat.completions.create(**kw)."""
    def __init__(self, *responses):
        self.responses, self.calls = list(responses), []
        self.chat = NS(completions=NS(create=self._create))

    async def _create(self, **kw):
        self.calls.append(kw)
        r = self.responses.pop(0)
        if isinstance(r, Exception):
            raise r
        return r


def chat_resp(content="", tool_calls=None, finish="stop", pt=100, ct=20, cached=0):
    return NS(choices=[NS(message=NS(content=content, tool_calls=tool_calls), finish_reason=finish)],
              usage=NS(prompt_tokens=pt, completion_tokens=ct, prompt_tokens_details=NS(cached_tokens=cached)))


def bad_request():
    return openai.BadRequestError("nope", response=httpx.Response(400, request=httpx.Request("POST", "http://x")), body=None)


SYS = [{"type": "text", "text": "SYSTEM", "cache_control": {"type": "ephemeral"}},
       {"type": "text", "text": "RECORD", "cache_control": {"type": "ephemeral"}}]


async def call(client, **kw):
    base = {"model": "gpt-5", "max_tokens": 500, "system": SYS, "messages": [{"role": "user", "content": "hi"}],
            "output_config": {"effort": "low"}}
    return await client.create(**(base | kw))


def test_openai_translation_tools_and_system():
    tc = NS(id="c1", function=NS(name="open_study", arguments='{"itemId": "ImagingStudy/a"}'))
    sdk = FakeSdk(chat_resp("Opening it.", [tc], "tool_calls", pt=1000, cached=400))
    resp = asyncio.run(call(providers.OpenAIClient("k", sdk=sdk), tools=llm.TOOLS))
    req = sdk.calls[0]
    assert req["messages"] == [{"role": "system", "content": "SYSTEM\n\nRECORD"}, {"role": "user", "content": "hi"}]
    assert "cache_control" not in json.dumps(req)
    assert req["tool_choice"] == "auto" and len(req["tools"]) == 5
    assert req["tools"][0] == {"type": "function", "function": {
        "name": "open_study", "description": llm.TOOLS[0]["description"], "parameters": llm.TOOLS[0]["input_schema"]}}
    assert req["max_completion_tokens"] == 500 and "max_tokens" not in req and req["reasoning_effort"] == "low"
    assert "extra_body" not in req
    assert [b.type for b in resp.content] == ["text", "tool_use"]
    assert resp.content[1].input == {"itemId": "ImagingStudy/a"} and resp.stop_reason == "tool_use"
    assert (resp.usage.input_tokens, resp.usage.cache_read_input_tokens, resp.usage.output_tokens) == (600, 400, 20)


def test_openai_translation_json_schema_and_length():
    sdk = FakeSdk(chat_resp('{"what": "x"}', finish="length"))
    resp = asyncio.run(call(providers.OpenAIClient("k", sdk=sdk),
                            output_config={"effort": "medium", "format": {"type": "json_schema", "schema": llm.FOCUS_SCHEMA}}))
    assert sdk.calls[0]["response_format"] == {"type": "json_schema", "json_schema": {
        "name": "out", "schema": llm.FOCUS_SCHEMA, "strict": True}}
    assert resp.stop_reason == "max_tokens" and llm._text_of(resp) == '{"what": "x"}'


def test_compatible_sends_think_false_and_uses_max_tokens():
    sdk = FakeSdk(chat_resp("<think>hmm</think>Hello."))
    resp = asyncio.run(call(providers.OpenAIClient(None, "http://localhost:11434/v1", compatible=True, sdk=sdk),
                            model="qwen3.5-9b-q8-local:latest"))
    req = sdk.calls[0]
    assert req["extra_body"] == {"think": False, "reasoning_effort": "none"} and req["max_tokens"] == 500 and "reasoning_effort" not in req
    assert llm._text_of(resp) == "Hello."


def test_fallback_without_schema_extracts_first_json_and_strips_think():
    out = ('<think>I should answer {"nope": 1}</think>Sure! Here you go:\n```json\n'
           '{"what": "a {brace}", "related": []}\n```\nBye {x}')
    sdk = FakeSdk(bad_request(), chat_resp(out))
    resp = asyncio.run(call(providers.OpenAIClient("k", sdk=sdk), tools=llm.TOOLS,
                            output_config={"effort": "low", "format": {"type": "json_schema", "schema": llm.FOCUS_SCHEMA}}))
    first, second = sdk.calls
    assert "response_format" in first and "tools" in first
    assert "response_format" not in second and "tools" not in second and "tool_choice" not in second
    assert "JSON schema" in second["messages"][0]["content"] and '"related"' in second["messages"][0]["content"]
    assert json.loads(llm._text_of(resp)) == {"what": "a {brace}", "related": []}


def test_fallback_not_attempted_without_schema_or_tools():
    sdk = FakeSdk(bad_request())
    with pytest.raises(openai.BadRequestError):
        asyncio.run(call(providers.OpenAIClient("k", sdk=sdk)))
    assert len(sdk.calls) == 1


def test_extract_json_helpers():
    assert providers.extract_json("no json here") is None
    assert json.loads(providers.extract_json('<think>{"a":1}</think> text {"b": [1, {"c": 2}]} tail')) == {"b": [1, {"c": 2}]}
    assert providers.strip_think("<think>\nx\n</think>\n\nanswer") == "answer"


def test_upstream_openai_errors_map_to_clean_llm_errors():
    class Busy:
        async def create(self, **kw):
            raise openai.RateLimitError("slow down", response=httpx.Response(
                429, request=httpx.Request("POST", "http://x")), body=None)
    llm.set_client(Busy())
    evs = run_chat()
    assert next(e for e in evs if e["type"] == "error")["message"] == llm.BUSY


# ---------- cost / budget / labels ----------
def test_on_prem_cost_zero_and_budget_not_applied():
    use_settings()
    llm_cost.add_spend(PID, 999.0)  # far over every limit
    assert llm_cost.budget_error(PID) is None
    fake = Fake(text_resp("Seen [[ImagingStudy/a]].", usage=usage(i=500000, o=500000)))
    llm.set_client(fake)
    evs = run_chat(kind="summary")
    assert "error" not in types(evs)
    m = next(e for e in evs if e["type"] == "meta")["meta"]
    assert m["costUsd"] == 0 and m["model"] == "qwen3.5-9b-q8-local:latest"
    assert m["modelLabel"] == "qwen3.5-9b-q8-local (on-prem)"
    assert fake.calls[0]["model"] == "qwen3.5-9b-q8-local:latest"


def test_anthropic_budget_still_applies():
    use_settings(provider="anthropic", main_model="claude-sonnet-5-5", note_model="claude-haiku-5-5", base_url=None)
    llm_cost.add_spend(PID, 999.0)
    assert llm_cost.budget_error(PID) is not None


def test_openai_cost_and_labels():
    use_settings(provider="openai", main_model="gpt-5", note_model="gpt-5-mini", base_url=None)
    assert llm_cost.cost_of(usage(i=1_000_000, o=1_000_000, cc=0, cr=0), "gpt-5") == pytest.approx(11.25)
    assert llm_cost.cost_of(usage(i=1_000_000, o=0, cc=0, cr=0), "gpt-5-mini") == pytest.approx(0.25)  # longest prefix wins
    assert llm_cost.meta(PID).model_label == "GPT-5 (OpenAI)"
    use_settings(provider="openai", main_model="o9-future", note_model="x", base_url=None)
    assert llm_cost.cost_of(usage(), "o9-future") == 0.0
    assert llm_cost.meta(PID).model_label == "o9-future (OpenAI, unknown price)"
    assert llm_cost.model_label("claude-opus-5-5") == "Claude Opus 5.5"


def test_two_roles_and_client_rebuilt_when_settings_change(monkeypatch):
    use_settings(provider="anthropic", main_model="claude-opus-5-5", note_model="claude-haiku-5-5", base_url=None)
    assert llm_cost.model_name() == "claude-opus-5-5" and llm_cost.note_model_name() == "claude-haiku-5-5"
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert llm.get_client() is None  # anthropic without a key: not configured
    monkeypatch.setenv("ANTHROPIC_API_KEY", KEY)
    assert isinstance(llm.get_client(), providers.AnthropicClient)
    use_settings(provider="openai", main_model="gpt-5", note_model="gpt-5-mini", base_url=None, api_key="sk-openai-0123456789",
                 api_key_set=True)
    assert isinstance(llm.get_client(), providers.OpenAIClient)
    use_settings()
    assert llm.get_client().compatible is True
