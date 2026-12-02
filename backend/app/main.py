import asyncio
import contextlib
import json
from contextlib import asynccontextmanager

from fastapi import Body, Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse

from pydantic import ValidationError

from . import llm, public, rules, rules_ai, search as search_mod, settings_api, store
from .bodyguard import BodySizeLimit
from .llm_models import (ChatRequest, FocusRequest, FocusResponse, LlmMeta, RuleProposal, RuleProposeRequest, RulesResponse,
                         RuleTest, SearchRequest, SearchResponse)
from . import llm_cost
from .models import Camel, PatientSummary, PatientTimeline, Report, Rule, Series
from .timeline import EMPTY_MARKS, doc_text, report_text


@asynccontextmanager
async def lifespan(_: FastAPI):
    warm = asyncio.create_task(store.list_patients())  # warm the cache; failures show up on first request
    yield
    warm.cancel()
    with contextlib.suppress(BaseException):
        await warm
    await store.aclose()


app = FastAPI(title="OncoTimeline backend", lifespan=lifespan)
app.add_middleware(BodySizeLimit)  # added before CORS = inside it, so a 413 still carries the CORS headers
app.add_middleware(
    CORSMiddleware,
    allow_origins=public.cors_origins(),
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["*"],
)
app.include_router(settings_api.router)


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/patients", response_model=list[PatientSummary])
async def patients() -> list[PatientSummary]:
    return await store.list_patients()


@app.get("/api/patients/{patient_id}/timeline", response_model=PatientTimeline)
async def timeline(patient_id: str) -> PatientTimeline:
    tl = await store.get_timeline(patient_id)
    if tl is None:
        raise HTTPException(404, "patient not found")
    return tl


@app.get("/api/text/{resource_type}/{rid}", response_model=Report)
async def text(resource_type: str, rid: str) -> Report:
    if resource_type not in ("DiagnosticReport", "DocumentReference"):
        raise HTTPException(404, "only DiagnosticReport and DocumentReference have text")
    res = await store.fhir_read(resource_type, rid)
    if res is None:
        raise HTTPException(404, "not found")
    item_id = f"{resource_type}/{rid}"
    ref = (res.get("subject") or {}).get("reference", "")
    tl = await store.get_timeline(ref.split("/", 1)[1]) if ref.startswith("Patient/") else None
    item = next((i for i in tl.items if i.id == item_id), None) if tl else None
    if resource_type == "DiagnosticReport":
        body = report_text(res)
        fallback = (res.get("code") or {}).get("text") or "Report"
        date = (res.get("effectiveDateTime") or "")[:10]
    else:
        body = doc_text(res)
        fallback = res.get("description") or "Clinical note"
        date = (res.get("date") or "")[:10]
    return Report(id=item_id, title=item.title if item else fallback, date=item.date if item else date,
                  text=body, is_empty=body in EMPTY_MARKS)


@app.get("/api/studies/{study_uid}/series", response_model=list[Series])
async def series(study_uid: str) -> list[Series]:
    rows = await store.orthanc_series(study_uid)
    if rows is None:
        raise HTTPException(404, "study not in local Orthanc")
    return rows


@app.get("/api/images/{study_uid}/{series_uid}/{index}")
async def image(study_uid: str, series_uid: str, index: int) -> Response:
    data = await store.rendered_jpeg(study_uid, series_uid, index)
    if data is None:
        raise HTTPException(404, "image not found")
    return Response(data, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


@app.post("/api/chat")
async def chat(req: ChatRequest, request: Request) -> StreamingResponse:
    ip = public.client_ip(request)

    async def lines():
        async for ev in llm.chat_events(req, ip):
            yield json.dumps(ev, ensure_ascii=False) + "\n"

    return StreamingResponse(lines(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})


@app.post("/api/focus", response_model=FocusResponse, response_model_by_alias=True)
async def focus(req: FocusRequest, request: Request):
    try:
        return await llm.focus(req, public.client_ip(request))
    except llm.LlmError as e:
        return JSONResponse({"message": e.message}, status_code=e.status)


@app.post("/api/search", response_model=SearchResponse, response_model_by_alias=True)
async def search(req: SearchRequest, request: Request):
    try:
        return await search_mod.search(req, public.client_ip(request))
    except llm.LlmError as e:
        return JSONResponse({"message": e.message}, status_code=e.status)
    except Exception as e:  # noqa: BLE001 - same clean error shape as chat; no SDK text in public mode
        llm.log.warning("search failed: %s", type(e).__name__)
        return JSONResponse({"message": "Something went wrong while searching."}, status_code=500)


# ---------- reading rules (records/contracts/rules.md) ----------
def _rule_error(e: rules.RuleError) -> JSONResponse:
    return JSONResponse({"message": e.message}, status_code=e.status)


def _rule_from(body: dict) -> Rule:
    try:
        return Rule.model_validate(body.get("rule") if isinstance(body, dict) else None)
    except ValidationError as e:
        x = e.errors()[0]
        where = ".".join(str(p) for p in x["loc"])
        raise rules.RuleError(422, f"{where + ': ' if where else ''}{x['msg'].removeprefix('Value error, ')}") from None


@app.get("/api/rules", response_model=RulesResponse, response_model_by_alias=True)
async def list_rules(request: Request) -> RulesResponse:
    return RulesResponse(rules=rules.all_rules(), can_edit=not public.enabled() and settings_api.is_local(request))


@app.post("/api/rules/test", response_model=RuleTest, response_model_by_alias=True)
async def test_rule(body: dict = Body(...)):
    try:
        return await rules.run_test(_rule_from(body))
    except rules.RuleError as e:
        return _rule_error(e)


@app.post("/api/rules/propose", response_model=RuleProposal, response_model_by_alias=True)
async def propose_rule(req: RuleProposeRequest, request: Request):
    try:
        return await rules_ai.propose(req, public.client_ip(request))
    except llm.LlmError as e:
        return JSONResponse({"message": e.message}, status_code=e.status)
    except Exception as e:  # noqa: BLE001 - same clean error shape as search; no SDK text in public mode
        llm.log.warning("rule proposal failed: %s", type(e).__name__)
        return JSONResponse({"message": "Something went wrong while drafting the rule."}, status_code=500)


@app.post("/api/rules", response_model=Rule, response_model_by_alias=True, dependencies=[Depends(settings_api.rules_write_only_here)])
async def save_rule(body: dict = Body(...)):
    try:
        return rules.add_rule(_rule_from(body))
    except rules.RuleError as e:
        return _rule_error(e)


@app.patch("/api/rules/{rule_id}", response_model=Rule, response_model_by_alias=True,
           dependencies=[Depends(settings_api.rules_write_only_here)])
async def switch_rule(rule_id: str, body: dict = Body(...)):
    if not isinstance(body, dict) or not isinstance(body.get("enabled"), bool):
        return JSONResponse({"message": "enabled must be true or false"}, status_code=422)
    try:
        return rules.set_enabled(rule_id, body["enabled"])
    except rules.RuleError as e:
        return _rule_error(e)


@app.delete("/api/rules/{rule_id}", status_code=204, dependencies=[Depends(settings_api.rules_write_only_here)])
async def remove_rule(rule_id: str):
    try:
        rules.delete_rule(rule_id)
    except rules.RuleError as e:
        return _rule_error(e)
    return Response(status_code=204)


class PublicConfig(Camel):
    public_mode: bool
    live_until: str | None
    total_limit_usd: float


@app.get("/api/public-config", response_model=PublicConfig, response_model_by_alias=True)
async def public_config() -> PublicConfig:
    """What the UI needs to know about public mode. No secrets."""
    u = public.live_until()
    return PublicConfig(public_mode=public.enabled(), live_until=u.isoformat() if u else None,
                        total_limit_usd=llm_cost.total_limit())


@app.get("/api/llm/status", response_model=LlmMeta, response_model_by_alias=True)
async def llm_status(patientId: str) -> LlmMeta:
    return llm.status(patientId)
