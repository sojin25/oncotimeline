"""CLI: structure a patient's clinic notes with Claude Haiku 5.5 ahead of time.
  uv run python -m app.prestructure <patientId> --dry-run   # count + estimated cost only, no API calls
  uv run python -m app.prestructure <patientId>             # process them (spends money; ask the owner first)"""
import argparse
import asyncio
import sys

from . import llm, llm_cost, notes, store


async def main(pid: str, dry: bool) -> int:
    try:
        tl = await store.get_timeline(pid)
        if tl is None:
            print(f"patient not found: {pid}")
            return 1
        total = len(notes.note_items(tl))
        todo = notes.pending(tl)
        est = len(todo) * notes.EST_USD_PER_NOTE
        print(f"patient {pid}: {total} notes in the record block, {len(todo)} not yet structured, "
              f"estimated cost ${est:.4f} ({llm_cost.note_model_name()})")
        if dry or not todo:
            return 0
        if llm.get_client() is None:
            print("AI is not configured.")
            return 1
        _, cost = await notes.ensure_structured(tl, llm._call, limit=None)
        print(f"done: {len(notes.note_items(tl)) - len(notes.pending(tl))}/{total} structured, actual cost ${cost:.4f}")
        return 0
    finally:
        await store.aclose()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("patient_id")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    sys.exit(asyncio.run(main(a.patient_id, a.dry_run)))
