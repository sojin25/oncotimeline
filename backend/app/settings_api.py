"""GET/PUT /api/settings and POST /api/settings/test (F-90–F-93). Localhost only; keys are returned masked and never logged."""
import logging
import time

import anthropic
import httpx
import openai
from fastapi import APIRouter, Depends, HTTPException, Request

from . import llm, providers, public, settings
from .llm_models import LlmKeys, LlmSettings, LlmSettingsUpdate, LlmTestResult

log = logging.getLogger("llm")
LOCAL_HOSTS = {"127.0.0.1", "::1"}


def not_in_public_mode() -> None:
    """Public mode: the Settings API does not exist (a proxy can make every client look like localhost)."""
    if public.enabled():
        raise HTTPException(404, "Not Found")


def is_local(request: Request) -> bool:
    return (request.client.host if request.client else None) in LOCAL_HOSTS


def localhost_only(request: Request) -> None:
    if not is_local(request):
        raise HTTPException(403, "Settings can only be changed from this computer.")


def rules_write_only_here(request: Request) -> None:
    """Saving, switching and deleting reading rules: not in public mode (404), and only from this computer (403)."""
    not_in_public_mode()
    if not is_local(request):
        raise HTTPException(403, "Rules can only be changed from this computer.")


router = APIRouter(prefix="/api/settings", dependencies=[Depends(not_in_public_mode), Depends(localhost_only)])


async def local_models(base_url: str | None) -> list[str]:
    """Models installed on the local OpenAI-compatible server (Ollama / vLLM / LM Studio), read live from /models."""
    if not base_url:
        return []
    try:
        async with httpx.AsyncClient(timeout=2.0) as c:
            r = await c.get(base_url.rstrip("/") + "/models")
        r.raise_for_status()
        return sorted({m["id"] for m in r.json().get("data", []) if isinstance(m, dict) and m.get("id")})
    except Exception:
        return []


async def view(a: settings.Active) -> LlmSettings:
    sug = dict(settings.SUGGESTED)
    local = await local_models(a.base_url or "http://localhost:11434/v1")
    if local:
        sug["openai_compatible"] = local
    return LlmSettings(provider=a.provider, main_model=a.main_model, note_model=a.note_model, base_url=a.base_url,
                       on_prem=a.on_prem, source=a.source, suggested_models=sug,
                       keys=LlmKeys(anthropic=settings.mask(a.keys.get("anthropic")), openai=settings.mask(a.keys.get("openai")),
                                    compatible=settings.mask(a.keys.get("compatible"))))


def _merged(u: LlmSettingsUpdate) -> settings.Active:
    return settings.apply_update(settings.active(), provider=u.provider, main_model=u.main_model, note_model=u.note_model,
                                 base_url=u.base_url, api_key=u.api_key, api_key_set="api_key" in u.model_fields_set)


@router.get("", response_model=LlmSettings, response_model_by_alias=True)
async def get_settings() -> LlmSettings:
    return await view(settings.active())


@router.put("", response_model=LlmSettings, response_model_by_alias=True)
async def put_settings(u: LlmSettingsUpdate) -> LlmSettings:
    a = _merged(u)
    settings.save(a)
    llm.set_client(None)  # next call builds the client for the new settings (a test-injected client is dropped too)
    return await view(settings.active())


def _fail(msg: str) -> LlmTestResult:
    return LlmTestResult(ok=False, message=msg, latency_ms=None)


@router.post("/test", response_model=LlmTestResult, response_model_by_alias=True)
async def test_settings(u: LlmSettingsUpdate) -> LlmTestResult:
    """One short call with the proposed settings (nothing is saved). Error texts never include the SDK's message (it can echo keys)."""
    a = _merged(u)
    client = providers.build_client(a)
    if client is None:
        return _fail("An API key is required." if a.provider != "openai_compatible" else "A base URL is required.")
    t0 = time.perf_counter()
    try:
        await client.create(model=a.main_model, max_tokens=20, system="Reply with the single word: ok",
                            messages=[{"role": "user", "content": "ping"}])
    except (anthropic.AuthenticationError, openai.AuthenticationError, anthropic.PermissionDeniedError, openai.PermissionDeniedError):
        return _fail("The server rejected the API key.")
    except (anthropic.NotFoundError, openai.NotFoundError):
        return _fail("Model or URL not found. Check the model name and the base URL.")
    except (anthropic.APIConnectionError, openai.APIConnectionError):
        return _fail("Could not connect. Check that the server is running and the base URL is right.")
    except (anthropic.APIStatusError, openai.APIStatusError) as e:
        return _fail(f"The server returned an error (HTTP {e.status_code}).")
    except Exception as e:  # noqa: BLE001 - never leak details; a failed test is a result, not a crash
        log.warning("settings test failed: %s", type(e).__name__)
        return _fail("The test call failed.")
    ms = round((time.perf_counter() - t0) * 1000)
    return LlmTestResult(ok=True, message=f"Connected ({a.main_model}).", latency_ms=ms)
