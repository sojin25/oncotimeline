"""Cost accounting, per-patient/total limits and the result cache for LLM calls (N-15 to N-17)."""
import hashlib
import json
import os
import re
from typing import Any

from . import public, settings
from .llm_models import LlmMeta
from .siim import ROOT

DATA = ROOT / "data" / "llm"

# USD per 1M tokens: (input, output, cache read). Cache write = input * 1.25.
PRICES = {"sonnet": (2.0, 10.0, 0.10), "opus": (4.0, 20.0, 0.20), "haiku": (0.10, 0.50, 0.01)}
# OpenAI: (input, output, cached input) USD per 1M tokens, longest matching prefix. Not listed -> 0 + "unknown price".
OPENAI_PRICES = {"gpt-5-nano": (0.05, 0.40, 0.005), "gpt-5-mini": (0.25, 2.0, 0.025), "gpt-5": (1.25, 10.0, 0.125),
                 "gpt-4.1-mini": (0.40, 1.60, 0.10), "gpt-4.1": (2.0, 8.0, 0.50),
                 "gpt-4o-mini": (0.15, 0.60, 0.075), "gpt-4o": (2.5, 10.0, 1.25)}


def model_name() -> str:
    return settings.active().main_model


def note_model_name() -> str:
    return settings.active().note_model


def on_prem() -> bool:
    return settings.active().on_prem


def cache_model() -> str:
    """Model part of result-cache keys. Plain model name for Anthropic (keeps existing caches), provider-prefixed otherwise."""
    a = settings.active()
    return a.main_model if a.provider == "anthropic" else f"{a.provider}:{a.main_model}"


def openai_price(model: str) -> tuple[float, float, float] | None:
    for k in sorted(OPENAI_PRICES, key=len, reverse=True):
        if model.startswith(k):
            return OPENAI_PRICES[k]
    return None


def model_label(model: str, provider: str = "anthropic") -> str:
    if provider == "openai":
        name = "GPT" + model[3:] if model.lower().startswith("gpt") else model
        return f"{name} (OpenAI{'' if openai_price(model) else ', unknown price'})"
    if provider == "openai_compatible":
        return f"{model.removesuffix(':latest')} (on-prem)"
    m = re.fullmatch(r"claude-(sonnet|opus|haiku)-(\d+)-(\d+)", model)
    return f"Claude {m.group(1).title()} {m.group(2)}.{m.group(3)}" if m else model


def _limit(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name) or default)
    except ValueError:
        return default


def patient_limit() -> float:
    return _limit("LLM_PATIENT_LIMIT_USD", 3.0)


def total_limit() -> float:
    return _limit("LLM_TOTAL_LIMIT_USD", 30.0 if public.enabled() else 60.0)


def _g(o: Any, k: str) -> int:
    v = o.get(k) if isinstance(o, dict) else getattr(o, k, 0)
    return v if isinstance(v, int | float) else 0


def cost_of(usage: Any, model: str) -> float:
    """USD from a response.usage. Uses usage.iterations (incl. fallback iterations) when present."""
    if not model.startswith("claude"):  # non-Claude: on-prem is free; OpenAI by its table; unknown price -> 0
        if on_prem() or (p := openai_price(model)) is None:
            return 0.0
        return (_g(usage, "input_tokens") * p[0] + _g(usage, "output_tokens") * p[1]
                + _g(usage, "cache_read_input_tokens") * p[2]) / 1e6
    base = PRICES["haiku" if "haiku" in model else "sonnet" if "sonnet" in model else "opus"]  # unknown -> pricier
    its = usage.get("iterations") if isinstance(usage, dict) else getattr(usage, "iterations", None)
    parts = its if isinstance(its, list) and its else [usage]
    total = 0.0
    for u in parts:
        um = u.get("model") if isinstance(u, dict) else getattr(u, "model", None)
        if isinstance(um, str) and um:  # a fallback iteration may have run on another model
            p_in, p_out, p_read = PRICES["haiku" if "haiku" in um else "sonnet" if "sonnet" in um else "opus"]
        else:
            p_in, p_out, p_read = base
        total += (_g(u, "input_tokens") * p_in + _g(u, "output_tokens") * p_out
                  + _g(u, "cache_creation_input_tokens") * p_in * 1.25
                  + _g(u, "cache_read_input_tokens") * p_read) / 1e6
    return total


# ---------- usage.json ----------
def _usage_file():
    return DATA / "usage.json"


def _read_all() -> dict:
    try:
        d = json.loads(_usage_file().read_text())
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _read_usage() -> dict[str, float]:
    try:
        return {k: float(v) for k, v in _read_all().get("patients", {}).items()}
    except (ValueError, AttributeError):
        return {}


def haiku_used(patient_id: str) -> bool:
    return patient_id in (_read_all().get("haiku") or [])


def spent(patient_id: str) -> tuple[float, float]:
    u = _read_usage()
    return u.get(patient_id, 0.0), sum(u.values())


def add_spend(patient_id: str, usd: float, haiku: bool = False) -> None:
    u = _read_usage()
    hk = list((_read_all().get("haiku")) or [])
    if haiku and patient_id not in hk:
        hk.append(patient_id)
    u[patient_id] = u.get(patient_id, 0.0) + usd
    DATA.mkdir(parents=True, exist_ok=True)
    tmp = _usage_file().with_suffix(".tmp")
    tmp.write_text(json.dumps({"patients": u, "totalUsd": sum(u.values()), "haiku": hk}, indent=1))
    os.replace(tmp, _usage_file())


# ---------- reservations: calls in flight count against the limits, so concurrent calls cannot all pass the check ----------
MAX_CALL_INPUT_USD = 1.0     # one call whose prompt alone would cost more than this is refused
CHARS_PER_TOKEN = 3          # conservative (real text is about 4)
_reserved: dict[str, float] = {}


def reserved(patient_id: str) -> tuple[float, float]:
    return _reserved.get(patient_id, 0.0), sum(_reserved.values())


def reserve(patient_id: str, usd: float) -> None:
    _reserved[patient_id] = _reserved.get(patient_id, 0.0) + usd


def release(patient_id: str, usd: float) -> None:
    left = _reserved.get(patient_id, 0.0) - usd
    if left > 1e-9:
        _reserved[patient_id] = left
    else:
        _reserved.pop(patient_id, None)


def estimate(model: str, prompt_chars: int, max_tokens: int) -> tuple[float, float]:
    """(prompt cost, worst-case cost) in USD before the call: prompt at the input price, the full max_tokens at the output
    price. Unknown or free models (on-prem, unpriced) -> (0, 0)."""
    if on_prem():
        return 0.0, 0.0
    if model.startswith("claude"):
        p_in, p_out, _ = PRICES["haiku" if "haiku" in model else "sonnet" if "sonnet" in model else "opus"]
    elif (p := openai_price(model)) is not None:
        p_in, p_out = p[0], p[1]
    else:
        return 0.0, 0.0
    inp = prompt_chars / CHARS_PER_TOKEN * p_in * 1.25 / 1e6
    return inp, inp + max_tokens * p_out / 1e6


def budget_error(patient_id: str) -> str | None:
    if on_prem():  # on-prem models cost nothing: limits do not apply
        return None
    p, t = spent(patient_id)
    rp, rt = reserved(patient_id)
    p, t = p + rp, t + rt
    if p >= patient_limit():
        return f"AI budget for this patient reached (${patient_limit():.2f})."
    if t >= total_limit():
        return f"AI budget for this demo reached (${total_limit():.2f})."
    return None


def total_budget_error() -> str | None:
    """Only the demo-wide limit (cross-patient search is not charged to a patient)."""
    if on_prem():
        return None
    if spent("")[1] + reserved("")[1] >= total_limit():
        return f"AI budget for this demo reached (${total_limit():.2f})."
    return None


def meta(patient_id: str, cost: float = 0.0, cached: bool = False) -> LlmMeta:
    p, t = spent(patient_id)
    a = settings.active()
    m = a.main_model
    label = model_label(m, a.provider)
    if haiku_used(patient_id) and a.note_model != m:  # the structuring model was used for this patient's notes
        label += f" + {model_label(a.note_model, a.provider).removeprefix('Claude ')} (notes)"
    return LlmMeta(model=m, model_label=label, cost_usd=round(0.0 if a.on_prem else cost, 6), cached=cached,
                   patient_spent_usd=round(p, 6), patient_limit_usd=patient_limit(),
                   total_spent_usd=round(t, 6), total_limit_usd=total_limit())


# ---------- result cache ----------
def cache_key(parts: dict) -> str:
    return hashlib.sha256(json.dumps(parts, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def cache_get(key: str) -> Any | None:
    try:
        return json.loads((DATA / "cache" / f"{key}.json").read_text())
    except (OSError, ValueError):
        return None


def cache_put(key: str, value: Any) -> None:
    d = DATA / "cache"
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / f"{key}.tmp"
    tmp.write_text(json.dumps(value, ensure_ascii=False))
    os.replace(tmp, d / f"{key}.json")
