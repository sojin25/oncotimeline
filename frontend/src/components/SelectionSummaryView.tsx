import { useRef, useState } from 'react';
import { ArrowDown, Check, ClipboardCopy } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { CiteButton, LabelChip, stripCites } from '@/components/CitedText';
import type { SelectionSummary } from '@/types/api';

const CAPTION = 'AI-generated suggestion. Not medical advice. Verify with the source record.';

/** Open an item from the summary but keep the multi-selection, so the user can keep working with it. */
function useOpen() {
  const apply = useAppStore((s) => s.applyUiAction);
  return (itemId: string) => {
    const { selectedItemIds: keep, explicitSelection } = useAppStore.getState();
    apply({ type: 'open_study', itemId });
    if (keep.length > 1 || explicitSelection) useAppStore.setState({ selectedItemIds: keep, explicitSelection });
  };
}

function Cites({ ids }: { ids: string[] }) {
  const items = useAppStore((s) => s.timeline?.items);
  const open = useOpen();
  return (
    <>
      {ids.map((id) => {
        const it = items?.find((i) => i.id === id);
        if (!it) return null;
        if (it.n !== null) return <CiteButton key={id} itemId={id} n={it.n} />;
        return <LabelChip key={id} item={it} onOpen={() => open(id)} />;
      })}
    </>
  );
}

function Points({ points }: { points: SelectionSummary['course'] }) {
  return (
    <ul className="mt-1 flex flex-col gap-1.5">
      {points.map((p, i) => (
        <li key={i} className="rounded-lg bg-slate-50 px-3 py-2 text-base leading-snug">
          {stripCites(p.text)} <Cites ids={p.citeIds} />
        </li>
      ))}
    </ul>
  );
}

/** Copies the clinical history (F-84). Falls back to a small selected textarea when the clipboard API is refused. */
function CopyHistory({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
      setTimeout(() => setState('idle'), 2000);
    } catch {
      setState('manual');
      setTimeout(() => areaRef.current?.select(), 0);
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={() => void copy()}
        className="inline-flex min-h-9 items-center gap-1.5 self-start rounded-lg border border-slate-400 bg-white px-3 text-sm font-semibold hover:bg-slate-50"
      >
        {state === 'copied' ? <Check size={16} aria-hidden /> : <ClipboardCopy size={16} aria-hidden />}
        {state === 'copied' ? 'Copied' : 'Copy as clinical history'}
      </button>
      {state === 'manual' && (
        <textarea ref={areaRef} readOnly value={text} aria-label="Clinical history. Press Ctrl+C or Cmd+C to copy." rows={4} className="w-full rounded-md border border-slate-400 p-2 text-sm" />
      )}
    </div>
  );
}

export function SelectionSummaryView({ result }: { result: SelectionSummary }) {
  const open = useOpen();
  const anchor = useAppStore((s) => (result.anchorItemId ? s.timeline?.items.find((i) => i.id === result.anchorItemId) : undefined));
  return (
    <div className="mt-3 flex flex-col gap-4">
      {result.course.length > 0 && (
        <section aria-labelledby="sum-course" className="rounded-lg border border-slate-300 bg-white px-3 py-2.5">
          <h3 id="sum-course" className="flex items-center gap-2 border-b border-slate-200 pb-1.5 text-lg font-bold leading-tight text-slate-900">
            <span aria-hidden className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-800 text-[15px] font-bold text-white">1</span>
            Course so far
          </h3>
          <Points points={result.course} />
        </section>
      )}
      {result.lookAt.length > 0 && (
        <section aria-labelledby="sum-lookat" className="rounded-lg border-2 border-blue-600 bg-blue-50 px-3 py-2.5">
          <h3 id="sum-lookat" className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-blue-200 pb-1.5 text-lg font-bold leading-tight text-blue-950">
            <span aria-hidden className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[15px] font-bold text-white">2</span>
            What to look at now
            {anchor && <span className="text-[14px] font-semibold text-blue-800">for {anchor.label} {anchor.date}</span>}
          </h3>
          <Points points={result.lookAt} />
        </section>
      )}

      {(result.superseded ?? []).length > 0 && (
        <section aria-labelledby="sum-superseded" data-demo="superseded" className="rounded-lg border-2 border-dashed border-slate-400 bg-slate-50 px-3 py-2.5">
          <h3 id="sum-superseded" className="flex items-center gap-2 border-b border-slate-300 pb-1.5 text-lg font-bold leading-tight text-slate-800">
            <span aria-hidden className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-500 text-[15px] font-bold text-white">3</span>
            Superseded by later records
          </h3>
          <ul className="mt-1.5 flex flex-col gap-2.5">
            {(result.superseded ?? []).map((r, i) => (
              <li key={i} className="flex flex-col gap-1 rounded-md bg-white px-2.5 py-2 text-base leading-snug">
                <div className="flex items-baseline gap-2">
                  <span className="w-14 shrink-0 text-xs font-bold uppercase tracking-wide text-slate-600">Earlier</span>
                  <div className="min-w-0 flex-1 text-slate-600"><s><span className="sr-only">Earlier statement, no longer current: </span>{stripCites(r.was)}</s> <Cites ids={r.wasCiteIds} /></div>
                </div>
                <ArrowDown size={16} className="ml-4 text-slate-500" aria-hidden />
                <div className="flex items-baseline gap-2">
                  <span className="w-14 shrink-0 text-xs font-bold uppercase tracking-wide text-blue-800">Now</span>
                  <div className="min-w-0 flex-1 font-medium text-slate-900"><span className="sr-only">Current statement: </span>{stripCites(r.now)} <Cites ids={r.nowCiteIds} /></div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <details className="group rounded-lg border border-slate-300 bg-white">
        <summary className="cursor-pointer select-none px-3 py-1.5 text-sm font-semibold text-slate-700">Details · {result.rows.length} item{result.rows.length === 1 ? '' : 's'}</summary>
      <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white">
        <table className="w-full border-collapse text-left text-sm">
          <caption className="sr-only">Selected items</caption>
          <thead>
            <tr className="border-b border-slate-300 bg-slate-50 text-[13px] font-semibold text-slate-600">
              <th className="px-2 py-1.5">Date</th>
              <th className="px-2 py-1.5">Kind</th>
              <th className="px-2 py-1.5">Key facts</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map((r) => (
              <tr key={r.itemId} className="border-b border-slate-200 last:border-b-0 hover:bg-blue-50">
                <td className="whitespace-nowrap px-2 py-1.5 align-top text-[13px]">
                  <button type="button" onClick={() => open(r.itemId)} className="font-semibold underline-offset-2 hover:underline">{r.date}</button>
                </td>
                <td className="whitespace-nowrap px-2 py-1.5 align-top font-semibold">{r.kind}</td>
                <td className="px-2 py-1.5 align-top">
                  <button type="button" onClick={() => open(r.itemId)} className="w-full text-left">
                    <div className="flex flex-col gap-1 leading-snug">{r.keyFacts.map((f, i) => <div key={i}>{f}</div>)}</div>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      </details>

      {result.suggestions.length > 0 && (
        <div className="rounded-lg border-2 border-amber-500 bg-amber-50 px-3 py-2.5" role="note" aria-label="AI suggestions">
          <div className="text-[13px] font-bold text-amber-900">Suggestions</div>
          <ul className="mt-1 flex flex-col gap-1.5">
            {result.suggestions.map((p, i) => (
              <li key={i} className="text-base leading-snug text-amber-950">
                {stripCites(p.text)} <Cites ids={p.citeIds} />
              </li>
            ))}
          </ul>
          <div className="mt-2 text-sm font-semibold text-amber-900">{CAPTION}</div>
        </div>
      )}

      {result.clinicalHistory.trim() !== '' && <CopyHistory text={result.clinicalHistory} />}
    </div>
  );
}
