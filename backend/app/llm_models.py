"""Request/response models for chat, focus and AI usage. Must match frontend/src/types/api.ts (camelCase on the wire)."""
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator
from pydantic.alias_generators import to_camel

from .models import Camel, Lane, Rule


Id = Annotated[str, StringConstraints(max_length=200)]  # every item / patient id that comes from a client


class _C(Camel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, protected_namespaces=())


class PaneState(_C):
    image_item_ids: list[Id] = Field(default_factory=list, max_length=2)
    text_item_id: Id | None = None


class TimeRange(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    from_: str = Field(alias="from", max_length=10)
    to: str = Field(max_length=10)


class ChatView(_C):
    selected_item_id: Id | None = None
    selected_item_ids: list[Id] = Field(default_factory=list, max_length=5000)
    panes: PaneState = Field(default_factory=PaneState)
    lanes: list[Lane] = Field(default_factory=list, max_length=20)
    time_range: TimeRange | None = None


class HistoryTurn(_C):
    role: Literal["user", "assistant"]
    text: str = Field(max_length=8000)


class ChatRequest(_C):
    screen: Literal["list", "patient"]
    patient_id: Id | None = None
    kind: Literal["message", "summary", "summarize"]
    message: str = Field(default="", max_length=4000)
    history: list[HistoryTurn] = Field(default_factory=list, max_length=50)
    view: ChatView = Field(default_factory=ChatView)
    summarize_item_ids: list[Id] | None = Field(default=None, max_length=5000)
    anchor_item_id: str | None = Field(default=None, max_length=200)


class FocusItem(_C):
    kind: Literal["item"]
    item_id: str = Field(max_length=200)


class FocusCompare(_C):
    kind: Literal["compare"]
    item_ids: list[Id] = Field(min_length=2, max_length=2)


class FocusRange(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    kind: Literal["range"]
    from_: str = Field(alias="from", pattern=r"^\d{4}-\d{2}-\d{2}$")
    to: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")


FocusTarget = Annotated[FocusItem | FocusCompare | FocusRange, Field(discriminator="kind")]


class FocusRequest(_C):
    patient_id: str = Field(max_length=100)
    target: FocusTarget


class FocusPoint(_C):
    text: str
    cite_ids: list[str] = Field(default_factory=list)


class FocusRelated(_C):
    item_id: str
    why: str


class FocusSection(_C):
    heading: str
    points: list[FocusPoint] = Field(default_factory=list)


class FocusResult(_C):
    kind: Literal["item", "compare", "range"]
    target_ids: list[str]
    what: str
    related: list[FocusRelated] = Field(default_factory=list)
    sections: list[FocusSection] = Field(default_factory=list)


class SummaryRow(_C):
    item_id: str
    date: str
    kind: str
    key_facts: list[str] = Field(default_factory=list)


class SupersededRow(_C):
    was: str
    was_cite_ids: list[str] = Field(default_factory=list)
    now: str
    now_cite_ids: list[str] = Field(default_factory=list)


class SelectionSummary(_C):
    item_ids: list[str]
    anchor_item_id: str | None = None
    course: list[FocusPoint] = Field(default_factory=list)
    look_at: list[FocusPoint] = Field(default_factory=list)
    rows: list[SummaryRow] = Field(default_factory=list)
    suggestions: list[FocusPoint] = Field(default_factory=list)
    superseded: list[SupersededRow] = Field(default_factory=list)  # absent in old recordings -> []
    clinical_history: str = ""


class LlmMeta(_C):
    model: str
    model_label: str
    cost_usd: float
    cached: bool
    patient_spent_usd: float
    patient_limit_usd: float
    total_spent_usd: float
    total_limit_usd: float


class SearchRequest(_C):
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class SearchMatch(_C):
    patient_id: str
    reason: str


class SearchResponse(_C):
    answer: str
    queries: list[str]
    matches: list[SearchMatch]
    total: int
    meta: LlmMeta


class FocusResponse(_C):
    result: FocusResult
    meta: LlmMeta


# ---- LLM settings (F-90–F-93, records/contracts/providers.md) ----
class LlmKeys(_C):
    anthropic: str | None = None
    openai: str | None = None
    compatible: str | None = None


class LlmSettings(_C):
    provider: Literal["anthropic", "openai", "openai_compatible"]
    main_model: str
    note_model: str
    base_url: str | None = None
    on_prem: bool
    keys: LlmKeys
    source: Literal["settings", "env", "default"]
    suggested_models: dict[str, list[str]]


class LlmSettingsUpdate(_C):
    provider: Literal["anthropic", "openai", "openai_compatible"]
    main_model: str = Field(min_length=1, max_length=200)
    note_model: str = Field(min_length=1, max_length=200)
    base_url: str | None = Field(default=None, max_length=500)
    api_key: str | None = Field(default=None, max_length=1000)  # not sent = unchanged; "" or null = delete

    @field_validator("main_model", "note_model")
    @classmethod
    def _strip_model(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("model name is required")
        return v

    @field_validator("base_url")
    @classmethod
    def _url(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        if v and not re.match(r"^https?://\S+$", v):
            raise ValueError("base URL must start with http:// or https://")
        return v or None

    @model_validator(mode="after")
    def _needs_url(self) -> "LlmSettingsUpdate":
        if self.provider == "openai_compatible" and not self.base_url:
            raise ValueError("base URL is required for an OpenAI-compatible server")
        return self


class LlmTestResult(_C):
    ok: bool
    message: str
    latency_ms: int | None = None


# ---- reading rules (records/contracts/rules.md) ----
class RuleHit(_C):
    patient_id: str
    patient_name: str
    item_id: str
    scan_label: str
    title: str
    days: int
    source_ids: list[str]


class RuleTest(_C):
    patients_checked: int
    scans_checked: int
    hits: list[RuleHit]
    hit_count: int
    patients_hit: int = 0   # patients with at least one hit (hits itself stops at 50)
    truncated: bool


class RulesResponse(_C):
    rules: list[Rule]
    can_edit: bool


class RuleBody(_C):
    rule: Rule


class RuleEnabledBody(_C):
    enabled: bool


class RuleProposeRequest(_C):
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class RuleProposal(_C):
    rule: Rule
    test: RuleTest
    note: str
    meta: LlmMeta
