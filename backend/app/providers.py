"""LLM provider clients. llm.py speaks the Anthropic request/response shape; AnthropicClient passes it through and
OpenAIClient translates it to Chat Completions (OpenAI, or any OpenAI-compatible server such as Ollama / vLLM)."""
import json
import logging
import re
from types import SimpleNamespace as NS
from typing import Any

import anthropic
import openai

from .settings import Active

log = logging.getLogger("llm")


class AnthropicClient:
    """Sonnet 5.5 goes through the beta endpoint with server-side fallback (refusals)."""

    def __init__(self, api_key: str | None = None) -> None:
        self._c = anthropic.AsyncAnthropic(api_key=api_key)  # None -> ANTHROPIC_API_KEY from env

    async def create(self, **kw: Any) -> Any:
        if kw["model"] == "claude-sonnet-5-5":
            try:
                return await self._c.beta.messages.create(
                    **kw, betas=["server-side-fallback-2026-07-01"], fallbacks="default")
            except anthropic.BadRequestError:
                log.warning("fallback beta rejected; retrying without it")
        return await self._c.messages.create(**kw)


# ---------- OpenAI-compatible ----------
_THINK = re.compile(r"<think>.*?</think>", re.S)
_REASONING_MODEL = re.compile(r"^(o\d|gpt-5)")
_FINISH = {"length": "max_tokens", "tool_calls": "tool_use", "content_filter": "refusal"}


def strip_think(text: str) -> str:
    return _THINK.sub("", text).strip()


def extract_json(text: str) -> str | None:
    """The first balanced JSON object in `text` (after stripping <think> and code fences), as a string."""
    text = strip_think(text)
    dec = json.JSONDecoder()
    for m in re.finditer(r"\{", text):
        try:
            obj, _ = dec.raw_decode(text[m.start():])
        except ValueError:
            continue
        if isinstance(obj, dict):
            return json.dumps(obj, ensure_ascii=False)
    return None


def _text_blocks(content: Any) -> str:
    if isinstance(content, str):
        return content
    return "\n\n".join(b.get("text", "") if isinstance(b, dict) else getattr(b, "text", "") for b in content or [])


def to_chat_messages(system: Any, messages: list[dict], extra_system: str = "") -> list[dict]:
    """system blocks (cache_control dropped) -> one system message; our messages carry plain text."""
    sys_text = "\n\n".join(t for t in (_text_blocks(system), extra_system) if t)
    out: list[dict] = [{"role": "system", "content": sys_text}] if sys_text else []
    for m in messages:
        c = m["content"]
        if isinstance(c, list) and any(isinstance(b, dict) and b.get("type") in ("tool_use", "tool_result") for b in c):
            out += _tool_turn(m["role"], c)
        else:
            out.append({"role": m["role"], "content": _text_blocks(c)})
    return out


def _tool_turn(role: str, blocks: list[dict]) -> list[dict]:
    """Anthropic tool_use (assistant) / tool_result (user) blocks -> Chat Completions tool_calls / role=tool messages."""
    text = "".join(b.get("text", "") for b in blocks if b.get("type") == "text")
    if role == "assistant":
        calls = [{"id": b["id"], "type": "function", "function": {"name": b["name"], "arguments": json.dumps(b.get("input") or {})}}
                 for b in blocks if b.get("type") == "tool_use"]
        return [{"role": "assistant", "content": text or None, "tool_calls": calls}]
    out = [{"role": "tool", "tool_call_id": b["tool_use_id"], "content": _text_blocks(b.get("content"))}
           for b in blocks if b.get("type") == "tool_result"]
    return out + ([{"role": "user", "content": text}] if text else [])


def to_chat_tools(tools: list[dict]) -> list[dict]:
    return [{"type": "function", "function": {"name": t["name"], "description": t.get("description", ""),
                                              "parameters": t["input_schema"]}} for t in tools]


def schema_instruction(schema: dict) -> str:
    return ("Respond with ONLY one JSON object (no prose, no code fence) that matches this JSON schema:\n"
            + json.dumps(schema, ensure_ascii=False))


def normalize_response(resp: Any, model: str, want_json: bool) -> Any:
    ch = resp.choices[0]
    msg = ch.message
    text = strip_think(getattr(msg, "content", None) or "")
    if want_json and text:
        try:
            json.loads(text)
        except ValueError:
            text = extract_json(text) or text
    blocks: list[Any] = [NS(type="text", text=text)] if text else []
    for tc in getattr(msg, "tool_calls", None) or []:
        fn = tc.function
        try:
            args = json.loads(fn.arguments or "{}")
        except ValueError:
            args = {}
        blocks.append(NS(type="tool_use", id=getattr(tc, "id", ""), name=fn.name, input=args))
    u = getattr(resp, "usage", None)
    cached = getattr(getattr(u, "prompt_tokens_details", None), "cached_tokens", 0) or 0
    prompt = getattr(u, "prompt_tokens", 0) or 0
    usage = NS(input_tokens=max(prompt - cached, 0), output_tokens=getattr(u, "completion_tokens", 0) or 0,
               cache_creation_input_tokens=0, cache_read_input_tokens=cached, model=model)
    stop = "tool_use" if any(b.type == "tool_use" for b in blocks) else _FINISH.get(ch.finish_reason or "", "end_turn")
    return NS(content=blocks, stop_reason=stop, usage=usage)


class OpenAIClient:
    """openai: api.openai.com. openai_compatible: base_url (Ollama / vLLM / LM Studio), thinking switched off."""

    def __init__(self, api_key: str | None, base_url: str | None = None, compatible: bool = False, sdk: Any = None) -> None:
        self.compatible = compatible
        self._c = sdk or openai.AsyncOpenAI(api_key=api_key or "none", base_url=base_url or None, max_retries=1,
                                            timeout=600.0 if compatible else 120.0)

    def _request(self, kw: dict, *, schema: bool, tools: bool) -> dict:
        oc = kw.get("output_config") or {}
        sch = (oc.get("format") or {}).get("schema")
        req: dict[str, Any] = {"model": kw["model"],
                               "messages": to_chat_messages(kw.get("system"), kw["messages"],
                                                            schema_instruction(sch) if sch and not schema else "")}
        req["max_completion_tokens" if not self.compatible else "max_tokens"] = kw["max_tokens"]
        if schema and sch:
            req["response_format"] = {"type": "json_schema", "json_schema": {"name": "out", "schema": sch, "strict": True}}
        if tools and kw.get("tools"):
            req["tools"] = to_chat_tools(kw["tools"])
            req["tool_choice"] = "auto"
        if self.compatible:
            # Ollama's /v1 endpoint ignores `think` (measured 2026-12-01: content "" and the whole budget spent on `reasoning`);
            # `reasoning_effort: "none"` is what switches thinking off there. `think` is kept for native-style servers.
            req["extra_body"] = {"think": False, "reasoning_effort": "none"}
        elif oc.get("effort") in ("low", "medium", "high") and _REASONING_MODEL.match(kw["model"]):
            req["reasoning_effort"] = oc["effort"]
        return req

    async def create(self, **kw: Any) -> Any:
        sch = ((kw.get("output_config") or {}).get("format") or {}).get("schema")
        has_tools = bool(kw.get("tools"))
        try:
            resp = await self._c.chat.completions.create(**self._request(kw, schema=True, tools=True))
        except (openai.BadRequestError, openai.UnprocessableEntityError):
            if not (sch or has_tools):
                raise
            log.warning("provider rejected json_schema/tools; retrying with prompt-only JSON and no tools")
            resp = await self._c.chat.completions.create(**self._request(kw, schema=False, tools=False))
        return normalize_response(resp, kw["model"], bool(sch))


def build_client(a: Active) -> Any | None:
    """A real client for the active settings, or None when it cannot be used (no key / no base_url)."""
    if a.provider == "anthropic":
        return AnthropicClient(a.key) if a.key else None
    if a.provider == "openai":
        return OpenAIClient(a.key) if a.key else None
    return OpenAIClient(a.key, a.base_url, compatible=True) if a.base_url else None
