"""LLM settings store (F-90–F-93, records/contracts/providers.md §2).
Precedence per field: data/settings.json (saved from the screen) > .env / environment > defaults.
Keys are stored in the file (chmod 600) and are only ever returned masked."""
import json
import os
from dataclasses import dataclass, field, replace
from typing import Literal

from .siim import ROOT

Provider = Literal["anthropic", "openai", "openai_compatible"]
PROVIDERS = ("anthropic", "openai", "openai_compatible")
KEY_SLOT = {"anthropic": "anthropic", "openai": "openai", "openai_compatible": "compatible"}
KEY_ENV = {"anthropic": "ANTHROPIC_API_KEY", "openai": "OPENAI_API_KEY", "compatible": "LLM_COMPAT_API_KEY"}
DEFAULTS = {"anthropic": ("claude-sonnet-5-5", "claude-haiku-5-5"),
            "openai": ("gpt-5", "gpt-5-mini"),
            "openai_compatible": ("qwen3.5-9b-q8-local:latest", "qwen3.5-9b-q8-local:latest")}
SUGGESTED = {"anthropic": ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"],
             "openai": ["gpt-6", "gpt-5", "gpt-5-mini"],
             "openai_compatible": ["qwen3.5-9b-q8-local:latest"]}

SETTINGS_FILE = ROOT / "data" / "settings.json"


@dataclass(frozen=True)
class Active:
    provider: str = "anthropic"
    main_model: str = "claude-sonnet-5-5"
    note_model: str = "claude-haiku-5-5"
    base_url: str | None = None
    keys: dict[str, str] = field(default_factory=dict)  # slots: anthropic / openai / compatible
    source: str = "default"

    @property
    def on_prem(self) -> bool:
        return self.provider == "openai_compatible"

    @property
    def key(self) -> str | None:
        return self.keys.get(KEY_SLOT[self.provider]) or None

    def signature(self) -> tuple:
        return (self.provider, self.base_url, self.key)


def mask(k: str | None) -> str | None:
    if not k:
        return None
    return f"{k[:3]}…{k[-4:]}" if len(k) >= 12 else "…"


def _read_file() -> dict | None:
    try:
        d = json.loads(SETTINGS_FILE.read_text())
        return d if isinstance(d, dict) else None
    except (OSError, ValueError):
        return None


def _str(v: object) -> str | None:
    return v.strip() if isinstance(v, str) and v.strip() else None


def active() -> Active:
    f = _read_file() or {}
    env = os.environ.get
    prov = _str(f.get("provider")) or _str(env("LLM_PROVIDER")) or "anthropic"
    if prov not in PROVIDERS:
        prov = "anthropic"
    d_main, d_note = DEFAULTS[prov]
    main = _str(f.get("mainModel")) or _str(env("LLM_MODEL")) or d_main
    note = _str(f.get("noteModel")) or _str(env("LLM_NOTE_MODEL")) or d_note
    base = _str(f.get("baseUrl")) or _str(env("LLM_BASE_URL"))
    fk = f.get("keys") if isinstance(f.get("keys"), dict) else {}
    keys = {s: k for s, e in KEY_ENV.items() if (k := _str(fk.get(s)) or _str(env(e)))}
    if f.get("provider"):
        source = "settings"
    elif any(env(n) for n in ("LLM_PROVIDER", "LLM_MODEL", "LLM_NOTE_MODEL", "LLM_BASE_URL", *KEY_ENV.values())):
        source = "env"
    else:
        source = "default"
    return Active(prov, main, note, base, keys, source)


def apply_update(cur: Active, *, provider: str, main_model: str, note_model: str, base_url: str | None,
                 api_key: str | None, api_key_set: bool) -> Active:
    """The Active that results from an update (pure; nothing is written)."""
    keys = dict(cur.keys)
    if api_key_set:
        slot = KEY_SLOT[provider]
        if api_key and api_key.strip():
            keys[slot] = api_key.strip()
        else:
            keys.pop(slot, None)
    return replace(cur, provider=provider, main_model=main_model.strip(), note_model=note_model.strip(),
                   base_url=(base_url or "").strip() or None, keys=keys, source="settings")


def save(a: Active) -> None:
    """Write data/settings.json with permission 600 (atomic). Only saved keys go to the file, not env ones."""
    f = _read_file() or {}
    fk = dict(f.get("keys") if isinstance(f.get("keys"), dict) else {})
    for slot, env_name in KEY_ENV.items():
        k = a.keys.get(slot)
        if k and k != os.environ.get(env_name):
            fk[slot] = k
        elif not k:
            fk.pop(slot, None)
    body = {"provider": a.provider, "mainModel": a.main_model, "noteModel": a.note_model, "baseUrl": a.base_url, "keys": fk}
    SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = SETTINGS_FILE.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(json.dumps(body, indent=1))
    os.chmod(tmp, 0o600)
    os.replace(tmp, SETTINGS_FILE)
