import { useEffect, useMemo } from 'react';
import { AlertTriangle } from 'lucide-react';
import { ModalShell } from '@/components/ModalShell';
import { CiteButton, LabelChip } from '@/components/CitedText';
import { flagsForItem } from '@/lib/flags';
import { useAppStore } from '@/store/useAppStore';
import { useFlagStore } from '@/store/useFlagStore';
import { useRulesStore } from '@/store/useRulesStore';
import type { ReadingFlag } from '@/types/api';

export const FLAG_CAPTION = 'Rule-based reminder from the record. Not a diagnosis.';

/** Amber button on the image pane header: reopens the window. */
export function FlagButton({ itemId, label }: { itemId: string; label?: string }) {
  const timeline = useAppStore((s) => s.timeline);
  const show = useFlagStore((s) => s.show);
  const n = useMemo(() => flagsForItem(timeline, itemId).length, [timeline, itemId]);
  if (n === 0) return null;
  return (
    <button
      type="button"
      data-demo="flag-button"
      aria-haspopup="dialog"
      onClick={() => show(itemId)}
      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-amber-500 bg-amber-100 px-2.5 text-sm font-semibold text-amber-950 hover:bg-amber-200"
    >
      <AlertTriangle size={14} className="text-amber-700" aria-hidden />
      {label ?? 'Check before reading'} · {n}
    </button>
  );
}

function Sources({ flag }: { flag: ReadingFlag }) {
  const items = useAppStore((s) => s.timeline?.items);
  const selected = useAppStore((s) => s.selectedItemId);
  const apply = useAppStore((s) => s.applyUiAction);
  const close = useFlagStore((s) => s.close);
  return (
    // The chip opens its record itself; the click then bubbles here and closes the window.
    <span className="flex flex-wrap items-center" onClick={close}>
      {flag.sourceIds.map((id) => {
        const it = items?.find((x) => x.id === id);
        if (!it) return null;
        return it.n === null
          ? <LabelChip key={id} item={it} onOpen={() => apply({ type: 'open_study', itemId: id })} />
          : <CiteButton key={id} itemId={id} n={it.n} active={selected === id} />;
      })}
    </span>
  );
}

/** Modal window listing every flag of the scan that was asked for. Esc, the close button or a click outside closes it. */
export function FlagDialog() {
  const itemId = useFlagStore((s) => s.openFor);
  const close = useFlagStore((s) => s.close);
  const openRules = useRulesStore((s) => s.openWindow);
  const timeline = useAppStore((s) => s.timeline);
  const item = timeline?.items.find((i) => i.id === itemId);
  const flags = useMemo(() => flagsForItem(timeline, itemId), [timeline, itemId]);
  const shown = itemId !== null && flags.length > 0;
  if (!shown) return null;

  return (
    <div data-demo="flag-dialog">
      <ModalShell
        titleId="flag-dialog-title"
        onClose={close}
        closeDemo="flag-close"
        className="max-w-xl"
        tone="amber"
        header={(
          <div className="flex items-center gap-2">
            <AlertTriangle size={20} className="shrink-0 text-amber-700" aria-hidden />
            <div className="min-w-0 flex-1">
              <h2 id="flag-dialog-title" className="text-lg font-bold text-amber-950">Check before reading</h2>
              {item && <div className="truncate text-sm text-amber-900">{item.title} · {item.date}</div>}
            </div>
          </div>
        )}
      >
        <ul className="min-h-0 flex-1 divide-y divide-slate-200 overflow-y-auto px-4">
          {flags.map((f) => (
            <li key={f.id} className="py-2.5">
              <div className="text-base font-bold leading-snug text-slate-900">{f.title}</div>
              <div className="mt-0.5 text-sm leading-snug text-slate-700"><span className="font-semibold text-slate-900">Why: </span>{f.detail}</div>
              <div className="mt-1 flex flex-wrap items-center gap-x-1 text-sm">
                <span className="font-semibold text-slate-600">Source{f.sourceIds.length > 1 ? 's' : ''}:</span>
                <Sources flag={f} />
              </div>
            </li>
          ))}
        </ul>
        <div className="flex shrink-0 items-center gap-3 border-t border-slate-200 px-4 py-2 text-sm text-slate-600">
          <span className="min-w-0 flex-1">{FLAG_CAPTION}</span>
          <button type="button" data-demo="manage-rules" onClick={() => { close(); openRules(); }} className="shrink-0 font-semibold text-blue-700 underline">Manage rules</button>
        </div>
      </ModalShell>
    </div>
  );
}

/** Mounted once on the patient screen: opens the window by itself the first time a flagged scan is shown (never while a chat answer streams). */
export function FlagAutoOpen() {
  const patientId = useAppStore((s) => s.patientId);
  const timeline = useAppStore((s) => s.timeline);
  const ids = useAppStore((s) => s.panes.imageItemIds);
  const busy = useAppStore((s) => s.chatBusy);
  const seen = useFlagStore((s) => s.seen);

  useEffect(() => { useFlagStore.getState().resetSession(); }, [patientId]);

  useEffect(() => {
    if (busy || ids.length !== 1) return;
    const id = ids[0]!;
    if (seen[id] || flagsForItem(timeline, id).length === 0) return;
    const st = useFlagStore.getState();
    st.markSeen(id);
    st.show(id);
  }, [busy, ids, timeline, seen]);

  return null;
}
