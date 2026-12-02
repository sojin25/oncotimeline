import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import * as api from '@/api/client';
import { cn } from '@/lib/utils';
import { FlagAutoOpen, FlagDialog } from '@/components/FlagDialog';
import { reportIdOf, useAppStore } from '@/store/useAppStore';
import type { Report, Series, TimelineItem } from '@/types/api';

// ---------- image ----------

function ImageView({ itemId }: { itemId: string }) {
  const item = useAppStore((s) => s.timeline?.items.find((i) => i.id === itemId));
  const studyUid = item?.studyUid ?? null;
  const [series, setSeries] = useState<Series[] | null>(null);
  const [sIdx, setSIdx] = useState(0);
  const [slice, setSlice] = useState(0);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState<{ src: string; ok: boolean } | null>(null);
  const countRef = useRef(1);

  useEffect(() => {
    setSeries(null); setSIdx(0); setSlice(0); setFailed(false);
    if (!studyUid) return;
    let alive = true;
    api.listSeries(studyUid)
      .then((r) => {
        if (!alive) return;
        // Start on the largest viewable series (a scout has 1-2 images), at its middle slice.
        let best = 0;
        r.forEach((x, i) => { if (x.viewable && (!r[best]?.viewable || x.instanceCount > r[best]!.instanceCount)) best = i; });
        setSeries(r); setSIdx(best); setSlice(Math.floor((r[best]?.instanceCount ?? 1) / 2));
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [studyUid]);

  const cur = series?.[sIdx];
  const count = cur?.instanceCount ?? 1;
  countRef.current = count;
  const src = studyUid && cur?.viewable ? api.imageUrl(studyUid, cur.seriesUid, slice) : null;

  // Prefetch only the neighbours of the current slice (series can have hundreds of slices).
  useEffect(() => {
    if (!studyUid || !cur?.viewable) return;
    for (const d of [-1, 1]) {
      const k = slice + d;
      if (k >= 0 && k < count) new Image().src = api.imageUrl(studyUid, cur.seriesUid, k);
    }
  }, [studyUid, cur, slice, count]);

  const move = (d: number) => setSlice((v) => Math.min(countRef.current - 1, Math.max(0, v + d)));
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => { e.preventDefault(); move(e.deltaY > 0 ? 1 : -1); };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  if (!studyUid) return <Empty text="This item has no image." />;
  if (failed) return <Empty text="The image list could not be loaded. Is the local server running?" />;
  if (series === null) return <div className="py-10 text-center text-slate-600">Loading image…</div>;
  if (!cur) return <Empty text="No series found for this study." />;

  return (
    <div
      ref={boxRef}
      tabIndex={0}
      data-demo="image-viewer"
      aria-label="Image viewer. Arrow up and down change the slice."
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); move(-1); }
        if (e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); move(1); }
      }}
      className="relative min-h-0 flex-1 overflow-hidden rounded-lg bg-[#0b1220]"
    >
      {src ? (
        <>
          <img
            src={src}
            onLoad={() => setLoaded({ src, ok: true })}
            onError={() => setLoaded({ src, ok: false })}
            alt={`${cur.description}, slice ${slice + 1} of ${count}`}
            className={cn('absolute inset-0 size-full object-contain', loaded?.src === src && loaded.ok ? '' : 'invisible')}
            draggable={false}
          />
          {loaded?.src !== src && <div className="absolute inset-0 flex items-center justify-center text-slate-300">Loading slice…</div>}
          {loaded?.src === src && !loaded.ok && <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-slate-300">This slice could not be loaded.</div>}
        </>
      ) : (
        <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-slate-300">This series cannot be shown as an image.</div>
      )}
      <select
        aria-label="Series"
        value={sIdx}
        onChange={(e) => { const i = Number(e.target.value); setSIdx(i); setSlice(Math.floor((series[i]?.instanceCount ?? 1) / 2)); }}
        className="absolute left-2 top-2 h-8 max-w-[80%] rounded-md border border-slate-500 bg-slate-900/80 px-2 text-sm text-white"
      >
        {series.map((s, i) => <option key={s.seriesUid} value={i}>{s.description}</option>)}
      </select>
      <div className="absolute inset-x-2 bottom-2 flex items-center gap-1.5">
        <button type="button" aria-label="Previous slice" onClick={() => move(-1)} disabled={slice <= 0} className="inline-flex size-8 items-center justify-center rounded-md border border-slate-500 bg-slate-900/80 text-white disabled:opacity-40"><ChevronUp size={16} aria-hidden /></button>
        <button type="button" aria-label="Next slice" onClick={() => move(1)} disabled={slice >= count - 1} className="inline-flex size-8 items-center justify-center rounded-md border border-slate-500 bg-slate-900/80 text-white disabled:opacity-40"><ChevronDown size={16} aria-hidden /></button>
        <div className="ml-auto rounded-md bg-slate-900/80 px-2 py-1 text-sm text-white">Slice {slice + 1} / {count}</div>
      </div>
    </div>
  );
}

// ---------- report ----------

const reportCache = new Map<string, Report>();

function NoteView({ itemId }: { itemId: string }) {
  const items = useAppStore((s) => s.timeline?.items);
  const reportId = items ? reportIdOf(items, itemId) : undefined;
  const reportItem = items?.find((i) => i.id === reportId);
  const n = reportItem?.n ?? null;
  const [report, setReport] = useState<Report | null>(reportId ? (reportCache.get(reportId) ?? null) : null);
  const [error, setError] = useState(false);

  useEffect(() => {
    setError(false);
    if (!reportId) { setReport(null); return; }
    const hit = reportCache.get(reportId);
    if (hit) { setReport(hit); return; }
    setReport(null);
    let alive = true;
    api.getReport(reportId).then((r) => { reportCache.set(reportId, r); if (alive) setReport(r); }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [reportId]);

  if (!reportId) return <Empty text="No report is linked to this item." />;
  if (error) return <Empty text="The report could not be loaded." />;
  if (!report) return <div className="py-10 text-center text-slate-600">Loading report…</div>;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {n !== null && <div className="inline-block rounded-xl border border-blue-700 px-2.5 py-0.5 text-[13px] font-semibold text-blue-700">Report {n}</div>}
        {reportItem?.lane === 'encounter' && <div className="inline-block rounded-xl border border-violet-700 px-2.5 py-0.5 text-[13px] font-semibold text-violet-700">Visit note</div>}
      </div>
      <h3 className="mb-0.5 mt-2.5 text-xl font-bold">{report.title}</h3>
      <div className="text-sm text-slate-600">{report.date}</div>
      {report.isEmpty ? (
        <div className="mt-4 rounded-lg border border-dashed border-slate-400 bg-slate-50 p-4 text-[17px] text-slate-700">
          This report has no text. It was left empty in the record.
        </div>
      ) : (
        <p className="mt-3.5 text-[17px] leading-relaxed">{report.text}</p>
      )}
    </div>
  );
}

function SyntheticBadge() {
  return <span className="rounded-full border border-violet-700 px-2 py-0.5 text-xs font-semibold text-violet-700">Synthetic</span>;
}

function trendOf(items: TimelineItem[], it: TimelineItem): TimelineItem[] {
  return items.filter((i) => i.lane === 'lab' && i.label === it.label && i.value !== null);
}

function MiniTrend({ series, current }: { series: TimelineItem[]; current: string }) {
  const W = 320, H = 90, P = 14;
  const vals = series.map((s) => s.value as number);
  const ref = series[0]?.refHigh ?? null;
  const all = ref !== null ? [...vals, ref] : vals;
  const lo = Math.min(...all), hi = Math.max(...all), span = hi - lo || 1;
  const t0 = Date.parse(series[0]!.date), t1 = Date.parse(series[series.length - 1]!.date), ts = t1 - t0 || 1;
  const x = (d: string) => P + ((Date.parse(d) - t0) / ts) * (W - 2 * P);
  const y = (v: number) => H - P - ((v - lo) / span) * (H - 2 * P);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-[360px]" role="img" aria-label={`Trend of ${series[0]!.label}`}>
      {ref !== null && <line x1={P} x2={W - P} y1={y(ref)} y2={y(ref)} stroke="#94a3b8" strokeDasharray="4 4" />}
      <polyline points={series.map((s) => `${x(s.date)},${y(s.value as number)}`).join(' ')} fill="none" stroke="#6d28d9" strokeWidth={2} strokeOpacity={0.6} />
      {series.map((s) => (
        <circle key={s.id} cx={x(s.date)} cy={y(s.value as number)} r={s.id === current ? 7 : 4} fill={s.id === current ? "#6d28d9" : "#fff"} stroke="#6d28d9" strokeWidth={2.5} />
      ))}
    </svg>
  );
}

function LabView({ item }: { item: TimelineItem }) {
  const items = useAppStore((s) => s.timeline?.items) ?? [];
  const series = trendOf(items, item);
  const high = item.refHigh !== null && item.value !== null && item.value > item.refHigh;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-block rounded-xl border border-violet-700 px-2.5 py-0.5 text-[13px] font-semibold text-violet-700">Lab result</div>
      </div>
      <h3 className="text-xl font-bold">{item.label}</h3>
      <div className="flex items-baseline gap-2">
        <span className="text-4xl font-bold">{item.value}</span>
        <span className="text-lg text-slate-700">{item.unit}</span>
        {high && <span className="rounded-full bg-violet-100 px-2 py-0.5 text-sm font-semibold text-violet-900">Above reference</span>}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[17px]">
        <dt className="text-slate-600">Date</dt><dd>{item.date}</dd>
        <dt className="text-slate-600">Reference</dt><dd>{item.refHigh !== null ? `up to ${item.refHigh} ${item.unit ?? ''}` : 'not set'}</dd>
      </dl>
      {series.length > 1 && (
        <div>
          <div className="text-[13px] font-semibold text-slate-600">Trend ({series.length} results, {series[0]!.date} to {series[series.length - 1]!.date})</div>
          <MiniTrend series={series} current={item.id} />
        </div>
      )}
    </div>
  );
}

function MedView({ item }: { item: TimelineItem }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-block rounded-xl border border-violet-700 px-2.5 py-0.5 text-[13px] font-semibold text-violet-700">Medication</div>
      </div>
      <h3 className="text-xl font-bold">{item.label}</h3>
      <p className="text-[17px] leading-relaxed">{item.title}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[17px]">
        <dt className="text-slate-600">Started</dt><dd>{item.date}</dd>
        <dt className="text-slate-600">Stopped</dt><dd>{item.endDate ?? 'still ongoing'}</dd>
        <dt className="text-slate-600">Status</dt><dd className="font-semibold">{item.endDate ? 'Completed' : 'Active'}</dd>
      </dl>
    </div>
  );
}

function ReportView({ itemId }: { itemId: string }) {
  const item = useAppStore((s) => s.timeline?.items.find((i) => i.id === itemId));
  if (item?.lane === 'lab') return <LabView item={item} />;
  if (item?.lane === 'medication') return <MedView item={item} />;
  return <NoteView itemId={itemId} />;
}

function Empty({ text }: { text: string }) {
  return <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-slate-300 p-6 text-center text-slate-600">{text}</div>;
}

// ---------- pane shells (roles are fixed: left = image, right = text) ----------

function PaneShell({ label, title, extra, scroll = true, children }: { label: string; title: string; extra?: ReactNode; scroll?: boolean; children: ReactNode }) {
  return (
    <section
      aria-label={label}
      className="flex min-h-0 min-w-0 flex-col gap-2 overflow-hidden rounded-xl border border-slate-300 bg-white px-3 py-2"
    >
      <div className="flex h-8 shrink-0 items-center gap-2">
        <div className="text-[13px] font-semibold text-slate-600">{label}</div>
        <div className="min-w-0 flex-1 truncate text-base font-bold" title={title}>{title}</div>
        {extra}
      </div>
      <div className={cn('flex min-h-0 flex-1 flex-col', scroll ? 'overflow-y-auto' : 'overflow-hidden')}>{children}</div>
    </section>
  );
}

export function ImagePane() {
  const ids = useAppStore((s) => s.panes.imageItemIds);
  const items = useAppStore((s) => s.timeline?.items);
  const apply = useAppStore((s) => s.applyUiAction);
  const find = (id: string) => items?.find((i) => i.id === id);
  const comparing = ids.length === 2;
  const title = ids.length === 0 ? 'No image' : comparing ? `Compare · ${find(ids[0]!)?.date ?? ''} vs ${find(ids[1]!)?.date ?? ''}` : (find(ids[0]!)?.title ?? ids[0]!);
  return (
    <>
    <FlagAutoOpen />
    <FlagDialog />
    <PaneShell
      label="Image"
      scroll={false}
      title={title}
      extra={comparing ? (
        <button
          type="button"
          onClick={() => apply({ type: 'end_compare' })}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border-2 border-slate-900 bg-white px-2.5 text-sm font-semibold hover:bg-slate-50"
        >
          <X size={14} aria-hidden /> End compare
        </button>
      ) : null}
    >
      {ids.length === 0 && <Empty text="Select an imaging study on the timeline, or ask the chat to open one." />}
      {ids.length === 1 && <ImageView key={ids[0]} itemId={ids[0]!} />}
      {comparing && (
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-2 gap-2">
          {ids.map((id) => (
            <div key={id} className="flex min-h-0 min-w-0 flex-col gap-1">
              <div className="flex h-7 items-center gap-2">
                <div className="min-w-0 flex-1 truncate text-sm font-semibold">{find(id)?.date} · {find(id)?.label}</div>
              </div>
              <ImageView itemId={id} />
            </div>
          ))}
        </div>
      )}
    </PaneShell>
    </>
  );
}

export function TextPane() {
  const id = useAppStore((s) => s.panes.textItemId);
  const item = useAppStore((s) => (id ? s.timeline?.items.find((i) => i.id === id) : undefined));
  const word = item?.lane === 'encounter' ? 'Visit note' : item?.lane === 'lab' ? 'Lab' : item?.lane === 'medication' ? 'Medication' : 'Report';
  return (
    <PaneShell
      label="Text"
      title={item ? `${word} · ${item.title}` : 'No text'}
      extra={item?.synthetic && <SyntheticBadge />}
    >
      {id ? <ReportView itemId={id} /> : <Empty text="The report or record for the selected item appears here." />}
    </PaneShell>
  );
}
