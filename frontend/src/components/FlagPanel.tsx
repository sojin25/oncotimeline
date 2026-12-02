import { useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import { flagsForItem } from '@/lib/flags';
import { useAppStore } from '@/store/useAppStore';
import { useFlagStore } from '@/store/useFlagStore';
import type { ReadingFlag } from '@/types/api';

/** Most flag lines shown at once; the rest are behind "+N more" (opens the window). Keeps the chat history tall enough. */
const MAX_LINES = 3;

interface Group { itemId: string; label: string; flags: ReadingFlag[] }

/**
 * Always-visible "Check before reading" panel in the chat column, for the scan(s) open in the image pane.
 * Clicking the header or a line opens the window (details, why, sources). Collapsible: the collapsed header still shows the count.
 */
export function FlagPanel() {
  const timeline = useAppStore((s) => s.timeline);
  const ids = useAppStore((s) => s.panes.imageItemIds);
  const show = useFlagStore((s) => s.show);
  const [open, setOpen] = useState(true);

  const { groups, imaging } = useMemo(() => {
    const items = timeline?.items ?? [];
    const gs: Group[] = [];
    let img = false;
    for (const id of ids) {
      const it = items.find((i) => i.id === id);
      if (it?.lane === 'imaging') img = true;
      const flags = flagsForItem(timeline, id);
      if (flags.length > 0) gs.push({ itemId: id, label: it ? `${it.label} ${it.date}` : id, flags });
    }
    return { groups: gs, imaging: img };
  }, [timeline, ids]);

  const total = groups.reduce((a, g) => a + g.flags.length, 0);
  if (total === 0) {
    return imaging
      ? <div data-demo="flag-panel" className="shrink-0 px-1 text-sm text-slate-600">No reading cautions for this study</div>
      : null;
  }

  const compare = groups.length > 1 || ids.length === 2;
  // Lines to show, in order, up to the cap.
  let budget = MAX_LINES;
  const shown = groups.map((g) => {
    const take = g.flags.slice(0, Math.max(0, budget));
    budget -= take.length;
    return { ...g, take };
  });
  const hidden = total - shown.reduce((a, g) => a + g.take.length, 0);
  const firstId = groups[0]!.itemId;
  const head = groups.length > 1 ? `${groups.length} scans` : groups[0]!.label;

  return (
    <section data-demo="flag-panel" aria-label="Check before reading" className="shrink-0 rounded-lg border border-amber-400 bg-amber-50 text-sm text-amber-950">
      <div className="flex items-center">
        <button type="button" aria-expanded={open} aria-label={open ? 'Collapse the panel' : 'Expand the panel'} onClick={() => setOpen(!open)} className="inline-flex h-7 w-7 shrink-0 items-center justify-center">
          {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        </button>
        <button type="button" data-demo="flag-panel-open" onClick={() => show(firstId)} className="flex h-7 min-w-0 flex-1 items-center gap-1.5 pr-2 text-left font-semibold">
          <AlertTriangle size={14} className="shrink-0 text-amber-700" aria-hidden />
          <span className="shrink-0">Check before reading · {total}</span>
          <span className="min-w-0 flex-1 truncate font-normal text-amber-900" title={head}>{head}</span>
        </button>
      </div>
      {open && (
        <ul className="border-t border-amber-200 px-2 pb-1">
          {shown.map((g) => g.take.length > 0 && (
            <li key={g.itemId}>
              {compare && <div className="truncate pt-0.5 text-xs font-semibold text-amber-900">{g.label}</div>}
              <ul>
                {g.take.map((f) => (
                  <li key={f.id}>
                    <button type="button" onClick={() => show(g.itemId)} title={f.title} className="block w-full truncate py-0.5 text-left leading-snug hover:underline">
                      {f.title}
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
          {hidden > 0 && (
            <li><button type="button" onClick={() => show(firstId)} className="py-0.5 text-left text-xs font-semibold text-amber-900 underline">+{hidden} more</button></li>
          )}
        </ul>
      )}
    </section>
  );
}
