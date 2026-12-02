"""API response models. Must match frontend/src/types/api.ts field-for-field (camelCase on the wire)."""
from typing import Literal

import re

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator
from pydantic.alias_generators import to_camel

Lane = Literal["imaging", "report", "pathology", "diagnosis", "encounter", "lab", "medication"]


class Camel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class PatientSummary(Camel):
    id: str
    name: str
    source: Literal["siim", "synthea"]
    has_images: bool
    main_diagnosis: str | None
    image_kinds: list[str]
    report_count: int
    study_count: int
    gender: str | None
    birth_date: str | None
    has_clinical: bool


class TimelineItem(Camel):
    id: str
    lane: Lane
    date: str
    label: str
    title: str
    n: int | None = None
    study_uid: str | None = None
    modality: str | None = None
    viewable: bool = False
    has_report_text: bool = False
    linked_ids: list[str] = []
    end_date: str | None = None
    value: float | None = None
    unit: str | None = None
    ref_high: float | None = None
    synthetic: bool = False


class ReadingFlag(Camel):
    id: str
    item_id: str
    kind: str  # the id of the rule that fired
    title: str
    detail: str
    days: int
    source_ids: list[str]


class PatientTimeline(Camel):
    patient: PatientSummary
    items: list[TimelineItem]
    flags: list[ReadingFlag] = []


class Report(Camel):
    id: str
    title: str
    date: str
    text: str
    is_empty: bool


class Series(Camel):
    series_uid: str
    modality: str
    description: str
    instance_count: int
    viewable: bool


# ---------- reading rules (records/contracts/rules.md) ----------
ScanType = Literal["PET", "CT", "MRI", "Mammogram", "Bone scan", "Any"]
LookFor = Literal["medication", "lab", "pathology", "encounter"]
Timing = Literal["ended_before", "started_before", "around"]
PLACEHOLDERS = {"days", "date", "names", "value", "unit"}
_BRACES = re.compile(r"\{([^{}]*)\}")


class Threshold(Camel):
    op: Literal[">=", ">", "<=", "<"]
    value: float
    unit: str = Field(max_length=20)


def check_template(s: str) -> str:
    bad = [m for m in _BRACES.findall(s) if m not in PLACEHOLDERS]
    if bad:
        raise ValueError(f"unknown placeholder {{{bad[0]}}}; allowed: " + ", ".join("{" + p + "}" for p in sorted(PLACEHOLDERS)))
    if "{" in _BRACES.sub("", s) or "}" in _BRACES.sub("", s):
        raise ValueError("stray curly brace; only {days} {date} {names} {value} {unit} are allowed")
    return s


class Rule(Camel):
    id: str = Field(pattern=r"^[a-z0-9-]{3,40}$")
    enabled: bool = True
    builtin: bool = False
    applies_to: list[ScanType] = Field(min_length=1, max_length=6)
    look_for: LookFor
    names: list[Annotated[str, StringConstraints(max_length=60)]] = Field(default_factory=list, max_length=40)
    exclude_words: list[Annotated[str, StringConstraints(max_length=40)]] = Field(default_factory=list, max_length=20)
    timing: Timing
    window_days: int = Field(ge=0, le=3650)
    threshold: Threshold | None = None
    title: str = Field(min_length=1, max_length=120)
    why: str = Field(min_length=1, max_length=300)
    title_ongoing: str | None = Field(default=None, max_length=120)  # used when the item's period includes the scan day
    why_ongoing: str | None = Field(default=None, max_length=300)
    source: str = Field(default="", max_length=200)
    created_by: str = Field(default="user", max_length=20)
    created_at: str = Field(default="", max_length=10)

    @field_validator("names")
    @classmethod
    def _names(cls, v: list[str]) -> list[str]:
        out = [n.strip().lower() for n in v]
        if any(len(n) < 3 or len(n) > 60 for n in out):
            raise ValueError("each name must be 3 to 60 characters (shorter words match too many things)")
        return list(dict.fromkeys(out))

    @field_validator("exclude_words")
    @classmethod
    def _exclude(cls, v: list[str]) -> list[str]:
        out = [n.strip().lower() for n in v]
        if any(len(n) < 2 or len(n) > 40 for n in out):
            raise ValueError("each excluded word must be 2 to 40 characters")
        return list(dict.fromkeys(out))

    @field_validator("title", "why", "title_ongoing", "why_ongoing")
    @classmethod
    def _tpl(cls, v: str | None) -> str | None:
        return check_template(v) if v is not None else None

    @model_validator(mode="after")
    def _cross(self) -> "Rule":
        if self.look_for != "pathology" and not self.names:
            raise ValueError(f"names are required when lookFor is {self.look_for}")
        if self.look_for != "lab" and self.threshold is not None:
            raise ValueError("threshold is only for lookFor = lab")
        return self
