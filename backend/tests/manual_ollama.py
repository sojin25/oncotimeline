"""Manual live check against a local Ollama (free). Not collected by pytest.
  uv run python tests/manual_ollama.py [model] [base_url]"""
import asyncio
import json
import sys
import time

from app import llm
from app.providers import OpenAIClient

MODEL = sys.argv[1] if len(sys.argv) > 1 else "qwen3.5-9b-q8-local:latest"
BASE = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:11434/v1"

RECORD = """PATIENT RECORD (patient id demo, Fake Person, gender female, born 1960-01-01, main diagnosis: colon cancer, source synthea)
ImagingStudy/a | imaging | 2020-01-10 | CT | CT chest abdomen pelvis |
ImagingStudy/b | imaging | 2020-07-12 | PET/CT | PET/CT whole body |
DiagnosticReport/r1 | report | 2020-01-11 | Report | CT report: 3 cm mass in the sigmoid colon. |
Observation/c1 | lab | 2020-01-05 | CEA | CEA 12.4 ng/mL (ref high 5) |
MedicationRequest/m1 | medication | 2020-02-01 | Rx | Capecitabine |"""


async def main() -> None:
    c = OpenAIClient(None, BASE, compatible=True)
    sysb = [{"type": "text", "text": llm.SYSTEM, "cache_control": {"type": "ephemeral"}},
            {"type": "text", "text": RECORD, "cache_control": {"type": "ephemeral"}}]
    user = ("Explain this one item. Fill: what = one line saying what this data is; related = other items related to it with a "
            "short reason; sections = exactly one section with heading 'What to look for' and 2-3 points.\n"
            "Target items:\nImagingStudy/b | imaging | 2020-07-12 | PET/CT | PET/CT whole body |\n"
            "Cite item ids from the record list only, in citeIds.")
    t0 = time.perf_counter()
    r = await c.create(model=MODEL, max_tokens=2000, system=sysb, messages=[{"role": "user", "content": user}],
                       output_config={"effort": "medium", "format": {"type": "json_schema", "schema": llm.FOCUS_SCHEMA}})
    dt = time.perf_counter() - t0
    text = llm._text_of(r)
    try:
        parsed = json.loads(text)
        ok = all(k in parsed for k in ("what", "related", "sections"))
    except ValueError:
        parsed, ok = None, False
    print(f"[structured] {dt:.1f}s stop={r.stop_reason} out_tokens={r.usage.output_tokens} json_parsed={parsed is not None} schema_keys_ok={ok}")
    print((json.dumps(parsed, ensure_ascii=False) if parsed else text)[:600])

    t0 = time.perf_counter()
    r = await c.create(model=MODEL, max_tokens=200, system=sysb,
                       messages=[{"role": "user", "content": "What was the CEA value? Answer in one sentence and cite the id."}])
    print(f"[plain] {time.perf_counter() - t0:.1f}s stop={r.stop_reason} out_tokens={r.usage.output_tokens}")
    print(llm._text_of(r)[:300])


asyncio.run(main())
