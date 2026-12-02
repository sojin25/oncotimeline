import { Fragment, useMemo } from 'react';
import { useAppStore } from '@/store/useAppStore';
import { cn } from '@/lib/utils';
import type { TimelineItem } from '@/types/api';

/** Short chip text for an item without a report number, e.g. "CEA 11/03". */
export function chipLabel(it: TimelineItem): string {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(it.date);
  return `${it.label} ${m ? `${m[1]}/${m[2]}` : it.date}`;
}

export function LabelChip({ item, onOpen }: { item: TimelineItem; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Open ${item.title}`}
      className="mx-0.5 inline-flex min-h-8 items-center rounded-full border border-violet-700 bg-white px-2.5 align-middle text-sm font-semibold text-violet-700 hover:bg-violet-50"
    >
      {chipLabel(item)}
    </button>
  );
}

export function CiteButton({ itemId, n, active }: { itemId: string; n: number; active?: boolean }) {
  const apply = useAppStore((s) => s.applyUiAction);
  return (
    <button
      type="button"
      aria-label={`Open source ${n}`}
      onClick={() => apply({ type: 'open_study', itemId })}
      className={cn(
        'mx-0.5 inline-flex h-8 min-w-8 items-center justify-center rounded-full border border-blue-700 px-2 text-sm font-semibold align-middle',
        active ? 'bg-blue-700 text-white' : 'bg-white text-blue-700 hover:bg-blue-50',
      )}
    >
      {n}
    </button>
  );
}

/** Point texts carry their sources in citeIds (shown as chips); drop any [[ItemId]] tokens left inside the sentence. */
export function stripCites(text: string): string {
  return text.replace(/\s*\[\[[^\]]*\]\]/g, '').trim();
}

/** While streaming, a citation may be cut mid-token: drop a trailing partial "[", "[[..." or "[[...]" so it never shows as raw brackets. */
export function holdBackPartialCite(text: string): string {
  return text.replace(/\[\[[^\]]*\]?$/, '').replace(/\[$/, '');
}

/** Renders text with [[ItemId]] replaced by numbered buttons (number = the item's n). */
export function CitedText({ text }: { text: string }) {
  const items = useAppStore((s) => s.timeline?.items);
  const selected = useAppStore((s) => s.selectedItemId);
  const apply = useAppStore((s) => s.applyUiAction);
  const parts = useMemo(() => holdBackPartialCite(text).split(/(\[\[[^\]]+\]\])/g), [text]);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^\[\[([^\]]+)\]\]$/.exec(p);
        if (!m) return <Fragment key={i}>{p}</Fragment>;
        const id = m[1]!;
        const it = items?.find((x) => x.id === id);
        if (!it) return null;
        if (it.n === null) return <LabelChip key={i} item={it} onOpen={() => apply({ type: 'open_study', itemId: id })} />;
        const linked = it.linkedIds.includes(selected ?? '');
        return <CiteButton key={i} itemId={id} n={it.n} active={selected === id || linked} />;
      })}
    </>
  );
}

// ---------- chat answers: a minimal safe markdown subset ----------

/** One [[ItemId]] mark as the same chip CitedText draws (nothing when the item is unknown). */
function Chip({ id }: { id: string }) {
  const items = useAppStore((s) => s.timeline?.items);
  const selected = useAppStore((s) => s.selectedItemId);
  const apply = useAppStore((s) => s.applyUiAction);
  const it = items?.find((x) => x.id === id);
  if (!it) return null;
  if (it.n === null) return <LabelChip item={it} onOpen={() => apply({ type: 'open_study', itemId: id })} />;
  return <CiteButton itemId={id} n={it.n} active={selected === id || it.linkedIds.includes(selected ?? '')} />;
}

/** One line: **bold** and [[id]] chips. An unclosed ** at the end (half-revealed text) is bold-open, never raw asterisks. */
function Inline({ line }: { line: string }) {
  // A lone trailing "*" may be the first half of "**" still being revealed.
  const text = holdBackPartialCite(line).replace(/(^|[^*])\*$/, '$1');
  const parts = text.split(/(\[\[[^\]]+\]\]|\*\*)/g);
  let bold = false;
  const out: React.ReactNode[] = [];
  parts.forEach((p, i) => {
    if (p === '**') { bold = !bold; return; }
    if (p === '') return;
    const m = /^\[\[([^\]]+)\]\]$/.exec(p);
    if (m) { out.push(<Chip key={i} id={m[1]!} />); return; }
    out.push(bold ? <strong key={i} className="font-bold">{p}</strong> : <Fragment key={i}>{p}</Fragment>);
  });
  return <>{out}</>;
}

/**
 * Assistant chat text: **bold**, "- " / "* " bullets, blank line = paragraph break, plus [[id]] chips.
 * Built as React nodes (no HTML is ever parsed). Anything else stays plain text.
 */
export function RichText({ text }: { text: string }) {
  const lines = text.split('\n');
  const blocks: React.ReactNode[] = [];
  let bullets: string[] = [];
  const flush = (k: number) => {
    if (bullets.length === 0) return;
    const items = bullets;
    bullets = [];
    blocks.push(<ul key={`u${k}`} className="my-1 list-disc space-y-0.5 pl-5">{items.map((b, j) => <li key={j}><Inline line={b} /></li>)}</ul>);
  };
  lines.forEach((ln, i) => {
    const b = /^\s*[-*]\s+(.*)$/.exec(ln);
    if (b) { bullets.push(b[1]!); return; }
    flush(i);
    if (ln.trim() === '') { blocks.push(<div key={i} className="h-2" aria-hidden />); return; }
    blocks.push(<div key={i}><Inline line={ln} /></div>);
  });
  flush(lines.length);
  return <>{blocks}</>;
}
