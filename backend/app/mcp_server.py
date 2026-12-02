"""MCP server (stdio) for the reading rules (records/contracts/rules.md §5).
Run from backend/:  uv run python -m app.mcp_server
Every tool calls the same functions the web API uses. It reads the local FHIR server and the saved timelines only
(never the SIIM server), and returns no keys."""
from typing import Any

from mcp.server.mcpserver import MCPServer
from pydantic import ValidationError

from . import llm, public, rules, rules_ai, store
from .llm_models import RuleProposeRequest
from .models import Rule

mcp = MCPServer(
    "oncotimeline-rules",
    instructions=("Reading rules for OncoTimeline: rule-based reminders to check before reading a study (for example FDG PET "
                  "confounders). Flags come from rules, never from AI, and are not a diagnosis. A person must agree before a rule is saved."))


def _rule(data: dict) -> Rule:
    try:
        return Rule.model_validate(data)
    except ValidationError as e:
        x = e.errors()[0]
        raise ValueError(f"Invalid rule ({'.'.join(str(p) for p in x['loc'])}: {x['msg']})") from None


@mcp.tool()
async def list_rules() -> list[dict[str, Any]]:
    """List every reading rule (built-in and user-added) with its settings and whether it is switched on."""
    return [r.model_dump(by_alias=True) for r in rules.all_rules()]


@mcp.tool()
async def test_rule(rule: dict[str, Any]) -> dict[str, Any]:
    """Try a rule on every patient without saving it. Returns how many studies it applies to and which ones it would flag. No AI, no cost."""
    return (await rules.run_test(_rule(rule))).model_dump(by_alias=True)


@mcp.tool()
async def propose_rule(text: str) -> dict[str, Any]:
    """Draft a rule from plain language ("Flag a PET within 6 weeks after a biopsy"), then test it on every patient.
    This calls the AI model and COSTS MONEY (counted against the demo budget); the same sentence is answered from cache for free.
    It does not save anything: show the person the rule, the note and the test result first."""
    try:
        req = RuleProposeRequest(message=text)
        return (await rules_ai.propose(req)).model_dump(by_alias=True)
    except llm.LlmError as e:
        raise ValueError(e.message) from None


@mcp.tool()
async def save_rule(rule: dict[str, Any], confirmed_by_user: bool) -> dict[str, Any]:
    """Save a user-added rule. Set confirmed_by_user to true ONLY after a human has seen the rule's contents and its test
    result and agreed to save it. With false nothing is saved."""
    if not confirmed_by_user:
        raise ValueError("Not saved: ask the person to review the rule and the test result, then call again with confirmed_by_user=true.")
    if public.enabled():
        raise ValueError("Rules cannot be changed in public mode.")
    try:
        return rules.add_rule(_rule(rule)).model_dump(by_alias=True)
    except rules.RuleError as e:
        raise ValueError(e.message) from None


@mcp.tool()
async def set_rule_enabled(id: str, enabled: bool) -> dict[str, Any]:
    """Switch a rule (built-in or user-added) on or off. Flags use the new setting at the next request."""
    if public.enabled():
        raise ValueError("Rules cannot be changed in public mode.")
    try:
        return rules.set_enabled(id, enabled).model_dump(by_alias=True)
    except rules.RuleError as e:
        raise ValueError(e.message) from None


@mcp.tool()
async def get_reading_flags(patient_id: str) -> list[dict[str, Any]]:
    """The "check before reading" flags of one patient (id, itemId, kind = rule id, title, detail, days, sourceIds), from the enabled rules."""
    tl = await store.get_timeline(patient_id)
    if tl is None:
        raise ValueError(f"Patient '{patient_id}' not found.")
    return [f.model_dump(by_alias=True) for f in tl.flags]


@mcp.tool()
async def list_patients() -> list[dict[str, Any]]:
    """List the patients (id, name, source, main diagnosis, study and report counts)."""
    return [{"id": p.id, "name": p.name, "source": p.source, "mainDiagnosis": p.main_diagnosis,
             "studyCount": p.study_count, "reportCount": p.report_count} for p in await store.list_patients()]


if __name__ == "__main__":
    mcp.run()
