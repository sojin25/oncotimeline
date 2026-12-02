import { CitedText, CiteButton, LabelChip, stripCites } from '@/components/CitedText';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/store/useAppStore';
import type { FocusResult } from '@/types/api';

export function FocusSections({ focus }: { focus: FocusResult }) {
  const items = useAppStore((s) => s.timeline?.items);
  const apply = useAppStore((s) => s.applyUiAction);
  const tone = (h: string) => (h === 'Changed' ? 'bg-amber-50' : h === 'Now' ? 'bg-teal-50' : 'bg-slate-100');
  const cites = (ids: string[]) =>
    ids.map((id) => {
      const it = items?.find((i) => i.id === id);
      if (!it) return null;
      // Numbered reports get a number; labs, meds and visits get a label chip so the source can still be opened (F-72).
      return it.n !== null
        ? <CiteButton key={id} itemId={id} n={it.n} />
        : <LabelChip key={id} item={it} onOpen={() => apply({ type: 'open_study', itemId: id })} />;
    });
  return (
    <div className="flex flex-col gap-4">
      <div>
        <div className="text-[13px] font-semibold text-slate-600">What this is</div>
        <div className="mt-1 text-[17px] leading-snug"><CitedText text={focus.what} /></div>
      </div>
      {focus.related.length > 0 && (
        <div>
          <div className="text-[13px] font-semibold text-slate-600">Related items (highlighted on the timeline)</div>
          <div className="mt-1.5 flex flex-col gap-2">
            {focus.related.map((r) => {
              const it = items?.find((i) => i.id === r.itemId);
              return (
                <div key={r.itemId} className="rounded-lg border border-slate-400 bg-white px-3 py-2.5 hover:bg-slate-50">
                  <button type="button" onClick={() => apply({ type: 'open_study', itemId: r.itemId })} className="w-full text-left">
                    <span className="block text-base font-semibold">{it?.n != null ? `${it.n} · ` : ''}{it?.title ?? r.itemId}</span>
                  </button>
                  <div className="mt-0.5 text-sm text-slate-600"><CitedText text={r.why} /></div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {focus.sections.map((sec) => (
        <div key={sec.heading}>
          <div className="text-[13px] font-semibold text-slate-600">{stripCites(sec.heading)}</div>
          <div className="mt-1.5 flex flex-col gap-2">
            {sec.points.map((p, i) => (
              <div key={i} className={cn('rounded-lg px-3 py-2 text-base leading-snug', tone(sec.heading), sec.heading === 'What to look for' && 'bg-amber-50')}>
                {stripCites(p.text)} {cites(p.citeIds)}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

