import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ALL_LANES, highlightedIds, useAppStore } from '@/store/useAppStore';
import { TimeToolbar, Minimap } from '@/components/TimeToolbar';
import { adaptiveTicks, clampView, extentOf, isoOf, type View } from '@/lib/timeRange';
import type { Lane, ReadingFlag, TimelineItem } from '@/types/api';

// 4 colors: imaging / reports + pathology / diagnosis / clinical record
const C_IMAGING = '#1d4ed8';
const C_REPORT = '#475569';
const C_DX = '#0f766e';
const C_CLIN = '#6d28d9';
const LANE_COLOR: Record<Lane, string> = {
  imaging: C_IMAGING, report: C_REPORT, pathology: C_REPORT, diagnosis: C_DX, encounter: C_CLIN, lab: C_CLIN, medication: C_CLIN,
};
const LANE_NAME: Record<Lane, string> = {
  imaging: 'Imaging', report: 'Reports', pathology: 'Pathology', diagnosis: 'Diagnosis', encounter: 'Visits', lab: 'Labs', medication: 'Medication',
};
const LABEL_W = 112;
const ROW_H = 28;
const MARK_H = 20;
const MARK_GAP = 3;
const LAB_H = 22;
const BAR_H = 14;
const BAR_GAP = 3;
const SCROLLBAR = 18;

/** Reports and pathology show their number in a circle; everything else is a short pill. */
const isNumbered = (it: TimelineItem): boolean => (it.lane === 'report' || it.lane === 'pathology') && it.n !== null;

function markWidth(it: TimelineItem): number {
  return isNumbered(it) ? MARK_H : Math.max(28, it.label.length * 7 + 16);
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(900);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(640, el.clientWidth)));
    ro.observe(el);
    setW(Math.max(640, el.clientWidth));
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Width of a mark drawn as a plain dot (no label) when its label would not fit at its true date. */
const DOT_W = 12;

/**
 * Keep marks at their true dates: a labelled pill is used only when it fits between its neighbours'
 * true positions (and the lane edges); otherwise the mark becomes a dot. Only dots/circles may then be
 * nudged a little by `spread`, so a mark never drifts far from its date.
 */
function fitWidths(xs: number[], widths: number[], lo: number, hi: number, numbered: boolean[]): number[] {
  return widths.map((wd, i) => {
    if (numbered[i]) return wd;
    const x = xs[i]!;
    const left = i === 0 ? x - lo : (x - xs[i - 1]!) / 2;
    const right = i === xs.length - 1 ? hi - x : (xs[i + 1]! - x) / 2;
    return wd / 2 + MARK_GAP / 2 <= Math.min(left, right) ? wd : DOT_W;
  });
}

function spread(xs: number[], widths: number[], lo: number, hi: number): number[] {
  const out = [...xs];
  for (let i = 0; i < out.length; i++) {
    const min = i === 0 ? lo + widths[0]! / 2 : out[i - 1]! + widths[i - 1]! / 2 + MARK_GAP + widths[i]! / 2;
    if (out[i]! < min) out[i] = min;
  }
  for (let i = out.length - 1; i >= 0; i--) {
    const max = i === out.length - 1 ? hi - widths[i]! / 2 : out[i + 1]! - widths[i + 1]! / 2 - MARK_GAP - widths[i]! / 2;
    if (out[i]! > max) out[i] = max;
  }
  return out;
}

type Row =
  | { kind: 'marks'; key: string; lane: Lane; y: number; h: number; items: TimelineItem[] }
  | { kind: 'lab'; key: string; lane: 'lab'; y: number; h: number; items: TimelineItem[]; name: string }
  | { kind: 'med'; key: string; lane: 'medication'; y: number; h: number; items: TimelineItem[]; sub: Map<string, number>; subRows: number };

function buildRows(items: TimelineItem[], visible: Lane[]): Row[] {
  const rows: Row[] = [];
  let y = 0;
  for (const lane of visible) {
    const li = items.filter((i) => i.lane === lane);
    if (li.length === 0) continue;
    if (lane === 'lab') {
      const names = [...new Set(li.map((i) => i.label))];
      for (const name of names) {
        rows.push({ kind: 'lab', key: `lab-${name}`, lane: 'lab', y, h: LAB_H, items: li.filter((i) => i.label === name), name });
        y += LAB_H;
      }
    } else if (lane === 'medication') {
      // Greedy packing: a bar goes on the first sub-row where it does not overlap.
      const sub = new Map<string, number>();
      const ends: number[] = [];
      for (const m of [...li].sort((a, b) => a.date.localeCompare(b.date))) {
        const s = Date.parse(m.date);
        const e = m.endDate ? Date.parse(m.endDate) : Infinity;
        let k = ends.findIndex((x) => x < s);
        if (k < 0) { k = ends.length; ends.push(e); } else ends[k] = e;
        sub.set(m.id, k);
      }
      const h = ends.length * (BAR_H + BAR_GAP) + 8;
      rows.push({ kind: 'med', key: 'med', lane: 'medication', y, h, items: li, sub, subRows: ends.length });
      y += h;
    } else {
      rows.push({ kind: 'marks', key: lane, lane, y, h: ROW_H, items: li });
      y += ROW_H;
    }
  }
  return rows;
}

/** Height needed to show every visible lane without scrolling: section padding + toolbar + date axis + rows. */
export function timelineContentHeight(items: TimelineItem[], lanes: Lane[]): number {
  const visible = ALL_LANES.filter((l) => lanes.includes(l) && items.some((i) => i.lane === l));
  return 12 + 36 + 24 + buildRows(items, visible).reduce((a, r) => a + r.h, 0) + 4;
}

export function Timeline() {
  const timeline = useAppStore((s) => s.timeline);
  const loadError = useAppStore((s) => s.loadError);
  const lanes = useAppStore((s) => s.lanes);
  const focus = useAppStore((s) => s.focus);
  const selectedItemId = useAppStore((s) => s.selectedItemId);
  const selectedItemIds = useAppStore((s) => s.selectedItemIds);
  const panes = useAppStore((s) => s.panes);
  const timeRange = useAppStore((s) => s.timeRange);
  const apply = useAppStore((s) => s.applyUiAction);
  const toggleMulti = useAppStore((s) => s.toggleMulti);
  const selectItems = useAppStore((s) => s.selectItems);
  const nudge = useAppStore((s) => s.nudge);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (nudge === 0) return;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 2500);
    return () => clearTimeout(t);
  }, [nudge]);
  const clearMulti = useAppStore((s) => s.clearMulti);
  const [ref, width] = useWidth();
  const w = width - SCROLLBAR;

  const items = useMemo(() => timeline?.items ?? [], [timeline]);
  const lit = useMemo(
    () => highlightedIds({ timeline, focus, selectedItemId, selectedItemIds, panes }),
    [timeline, focus, selectedItemId, selectedItemIds, panes],
  );
  const multi = selectedItemIds.length > 1;
  const sel = items.find((i) => i.id === selectedItemId);

  const present = ALL_LANES.filter((l) => items.some((i) => i.lane === l));
  const visible = present.filter((l) => lanes.includes(l));
  const rows = useMemo(() => buildRows(items, visible), [items, visible]);

  const ext = useMemo(() => extentOf(items), [items]);
  const view = useMemo<View>(() => {
    if (!timeRange) return ext;
    // A range from chat may stick out of the extent: crop it (do not shift it).
    const from = Math.max(Date.parse(timeRange.from), ext.min);
    const to = Math.min(Date.parse(timeRange.to), ext.max);
    if (to <= from) return ext;
    const c = clampView(from, to, ext);
    return c ?? ext;
  }, [timeRange, ext]);
  const isAll = timeRange === null || (view.min === ext.min && view.max === ext.max);
  const lo = LABEL_W + 10;
  const hi = w - 16;
  const inView = (it: TimelineItem) => Date.parse(it.date) <= view.max && Date.parse(it.endDate ?? it.date) >= view.min;

  const setView = (from: number, to: number) => {
    const c = clampView(from, to, ext);
    apply({ type: 'set_time_range', from: c ? isoOf(c.min) : null, to: c ? isoOf(c.max) : null });
  };
  const centerMs = sel ? Date.parse(sel.date) : items.length ? Math.max(...items.map((i) => Date.parse(i.date))) : ext.min;

  const layout = useMemo(() => {
    const xOf = (iso: string) => lo + ((Date.parse(iso) - view.min) / (view.max - view.min)) * (hi - lo);
    const pos = new Map<string, { x: number; w: number }>();
    for (const r of buildRows(items.filter(inView), ALL_LANES)) {
      if (r.kind !== 'marks') continue;
      const trueXs = r.items.map((i) => xOf(i.date));
      const widths = fitWidths(trueXs, r.items.map(markWidth), lo, hi, r.items.map(isNumbered));
      const xs = spread(trueXs, widths, lo, hi);
      r.items.forEach((i, k) => pos.set(i.id, { x: xs[k]!, w: widths[k]! }));
    }
    return { pos, xOf, lo, hi, ticks: adaptiveTicks(view).map((t) => ({ x: lo + ((t.t - view.min) / (view.max - view.min)) * (hi - lo), label: t.label })) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, view, w]);

  // Live values for the wheel handler (a native, non-passive listener) and drags.
  const live = useRef({ view, lo, hi, setView });
  live.current = { view, lo, hi, setView };
  const [sel2, setSel2] = useState<{ a: number; b: number } | null>(null);
  const panRef = useRef<{ x: number; min: number; max: number } | null>(null);
  const selRef = useRef<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const L = live.current;
      const span = L.view.max - L.view.min;
      const perPx = span / (L.hi - L.lo);
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const x = e.clientX - el.getBoundingClientRect().left;
        const f = Math.exp(e.deltaY * 0.0025);
        const frac = Math.min(1, Math.max(0, (x - L.lo) / (L.hi - L.lo)));
        const tc = L.view.min + frac * span;
        L.setView(tc - frac * span * f, tc + (1 - frac) * span * f);
      } else if (e.shiftKey) {
        e.preventDefault();
        const d = (e.deltaX || e.deltaY) * perPx;
        L.setView(L.view.min + d, L.view.max + d);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ref, timeline]);

  const px = (e: React.PointerEvent<SVGElement>) => e.clientX - e.currentTarget.getBoundingClientRect().left;
  const tOf = (x: number) => view.min + ((x - lo) / (hi - lo)) * (view.max - view.min);
  const axisDown = (e: React.PointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    selRef.current = px(e);
    setSel2({ a: px(e), b: px(e) });
  };
  const axisMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (selRef.current === null) return;
    setSel2({ a: selRef.current, b: px(e) });
  };
  const axisUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const a = selRef.current;
    selRef.current = null;
    setSel2(null);
    if (a === null) return;
    const b = px(e);
    if (Math.abs(b - a) > 6) setView(tOf(Math.min(a, b)), tOf(Math.max(a, b)));
  };
  const bodyDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest('[role=button]')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    panRef.current = { x: px(e), min: view.min, max: view.max };
  };
  const bodyMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const p = panRef.current;
    if (!p) return;
    const dt = ((px(e) - p.x) / (hi - lo)) * (p.max - p.min);
    setView(p.min - dt, p.max - dt);
  };
  const bodyUp = () => { panRef.current = null; };
  const selRect = sel2 && Math.abs(sel2.b - sel2.a) > 2 ? { x: Math.min(sel2.a, sel2.b), w: Math.abs(sel2.b - sel2.a) } : null;

  const bodyH = rows.reduce((a, r) => a + r.h, 0) + 2;
  const focusOn = focus !== null;

  const flagsById = useMemo(() => {
    const m = new Map<string, ReadingFlag[]>();
    for (const f of timeline?.flags ?? []) m.set(f.itemId, [...(m.get(f.itemId) ?? []), f]);
    return m;
  }, [timeline?.flags]);
  const [hover, setHover] = useState<{ it: TimelineItem; x: number; y: number } | null>(null);
  const activate = (it: TimelineItem, shift: boolean) => {
    if (shift) toggleMulti(it.id);
    else apply({ type: 'open_study', itemId: it.id });
  };
  const handlers = (it: TimelineItem) => ({
    role: 'button' as const,
    'data-demo': 'item',
    'data-lane': it.lane,
    'data-label': it.label,
    'data-item-id': it.id,
    tabIndex: 0,
    onPointerEnter: (e: React.PointerEvent) => setHover({ it, x: e.clientX, y: e.clientY }),
    onPointerMove: (e: React.PointerEvent) => setHover({ it, x: e.clientX, y: e.clientY }),
    onPointerLeave: () => setHover(null),
    onFocus: (e: React.FocusEvent<Element>) => { const b = e.currentTarget.getBoundingClientRect(); setHover({ it, x: b.left + b.width / 2, y: b.top }); },
    onBlur: () => setHover(null),
    onClick: (e: React.MouseEvent) => activate(it, e.shiftKey),
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(it, e.shiftKey); } },
  });
  // Lane label = a button that selects every item of that row inside the shown range (F-80).
  const laneLabel = (r: Row, text: string, title: string) => {
    const ids = r.items.filter(inView).map((i) => i.id);
    const on = ids.length > 0 && ids.every((id) => selectedItemIds.includes(id));
    const fill = r.kind === 'lab' ? C_CLIN : LANE_COLOR[r.lane];
    const ty = r.kind === 'med' ? 12 : r.kind === 'lab' ? 15 : r.h / 2 + 4.5;
    const shown = text.length > 13 ? `${text.slice(0, 12)}…` : text;
    return (
      <g
        role="button"
        tabIndex={0}
        aria-pressed={on}
        data-demo={`lane-label-${r.lane}`}
        aria-label={`Select all ${text} items in the shown range`}
        onClick={(e) => selectItems(ids, e.shiftKey)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectItems(ids, e.shiftKey); } }}
        className="cursor-pointer outline-none focus-visible:[&>rect]:stroke-blue-700"
      >
        <rect x={0} y={r.y + 1} width={LABEL_W - 8} height={r.kind === 'med' ? 18 : r.h - 2} rx={5} fill={on ? '#e2e8f0' : 'transparent'} stroke={on ? '#0f172a' : 'transparent'} strokeWidth={on ? 1.5 : 1} />
        <text x={4} y={r.y + ty} fontSize={13} fontWeight={600} fill={fill}>{shown}</text>
        <title>{title}{ids.length ? ` · click selects ${ids.length} in range, Shift+click adds or removes` : ''}</title>
      </g>
    );
  };
  const tip = (it: TimelineItem) => `${it.title} · ${it.date}${it.endDate ? ` to ${it.endDate}` : ''}${it.synthetic ? ' · synthetic' : ''}`;

  const toggleLane = (lane: Lane) => {
    const on = lanes.includes(lane);
    const next = ALL_LANES.filter((l) => (l === lane ? !on : lanes.includes(l)));
    if (next.filter((l) => present.includes(l)).length === 0) return;
    apply({ type: 'set_timeline_lanes', lanes: next });
  };

  return (
    <section aria-label="Timeline" className="flex h-full min-h-0 flex-col rounded-xl border border-slate-300 bg-white px-3 py-1.5">
      {timeline !== null && (
        <div className={cn('mb-1 flex h-8 shrink-0 items-center gap-2 rounded-lg transition-shadow', flash && 'ring-2 ring-amber-500 ring-offset-2')}>
          <TimeToolbar view={view} ext={ext} isAll={isAll} centerMs={centerMs} setView={setView} />
          <LanesMenu present={present} lanes={lanes} onToggle={toggleLane} />
          {multi && (
            <button
              type="button"
              onClick={clearMulti}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-slate-400 bg-white px-2.5 text-sm font-semibold hover:bg-slate-50"
            >
              {selectedItemIds.length} items selected · Clear <X size={12} aria-hidden />
            </button>
          )}
          <Minimap items={items} ext={ext} view={view} setView={setView} />
        </div>
      )}

      <div ref={ref} className="flex min-h-0 w-full flex-1 select-none flex-col overflow-x-hidden">
        {timeline === null ? (
          <div className="py-10 text-center text-slate-600">{loadError ? "The timeline could not be loaded." : "Loading timeline…"}</div>
        ) : (
          <>
            <svg
              width={w} height={24} role="group" aria-label="Date axis. Drag to zoom to a period." className="block shrink-0 cursor-col-resize touch-none"
              onPointerDown={axisDown} onPointerMove={axisMove} onPointerUp={axisUp} onPointerCancel={() => { selRef.current = null; setSel2(null); }}
            >
              <title>Drag to zoom to a period</title>
              <rect x={0} y={0} width={w} height={24} fill="transparent" />
              {layout.ticks.map((t) => (
                <g key={t.label + t.x}>
                  <line x1={t.x} x2={t.x} y1={19} y2={24} stroke="#94a3b8" />
                  <text x={t.x} y={14} textAnchor="middle" fontSize={12} fill="#475569" pointerEvents="none">{t.label}</text>
                </g>
              ))}
              {selRect && <rect x={selRect.x} y={0} width={selRect.w} height={24} fill="#2563eb" fillOpacity={0.25} stroke="#1d4ed8" />}
            </svg>
            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden" style={{ scrollbarGutter: 'stable' }} tabIndex={-1}>
              <svg
                width={w} height={bodyH} role="group" aria-label="Patient timeline" className={cn('touch-none', !isAll && 'cursor-grab')}
                onPointerDown={bodyDown} onPointerMove={bodyMove} onPointerUp={bodyUp} onPointerCancel={bodyUp}
              >
                {layout.ticks.map((t) => <line key={`g${t.x}`} x1={t.x} x2={t.x} y1={0} y2={bodyH} stroke="#f1f5f9" />)}
                {selRect && <rect x={selRect.x} y={0} width={selRect.w} height={bodyH} fill="#2563eb" fillOpacity={0.12} pointerEvents="none" />}
                {rows.map((r) => {
                  const cy = r.y + r.h / 2;
                  return (
                    <g key={r.key}>
                      <line x1={0} x2={w - 8} y1={r.y + r.h - 0.5} y2={r.y + r.h - 0.5} stroke="#f1f5f9" strokeWidth={1} />
                      {r.kind === 'lab' ? (
                        <LabRow row={r} layout={layout} lit={lit} focusOn={focusOn} handlers={handlers} tip={tip} inView={inView} label={(title) => laneLabel(r, r.name, title)} />
                      ) : (
                        <>
                          {laneLabel(r, LANE_NAME[r.lane], `${LANE_NAME[r.lane]}${items.some((i) => i.lane === r.lane && i.synthetic) ? ' (synthetic demo data)' : ''}`)}
                          {r.kind === 'marks' && (
                            <>
                              <line x1={LABEL_W} x2={w - 8} y1={cy} y2={cy} stroke="#e2e8f0" strokeWidth={2} />
                              {r.items.filter(inView).map((it) => {
                                const p = layout.pos.get(it.id)!;
                                const on = lit.has(it.id);
                                const dim = focusOn && !on;
                                const my = r.y + (r.h - MARK_H) / 2;
                                return (
                                  <g
                                    key={it.id}
                                    {...handlers(it)}
                                    aria-label={`${LANE_NAME[r.lane]}: ${it.title}, ${it.date}`}
                                    opacity={dim ? 0.25 : 1}
                                    className="cursor-pointer outline-none focus-visible:[&>rect:first-child]:stroke-blue-700"
                                  >
                                    <rect x={p.x - p.w / 2 - 2} y={my - 2} width={p.w + 4} height={MARK_H + 4} rx={(MARK_H + 4) / 2} fill="none" stroke={on ? '#0f172a' : 'transparent'} strokeWidth={multi ? 3 : 2} />
                                    <rect x={p.x - p.w / 2} y={my} width={p.w} height={MARK_H} rx={MARK_H / 2} fill={LANE_COLOR[r.lane]} />
                                    {flagsById.has(it.id) && <circle data-demo="flag-mark" cx={p.x + p.w / 2 - 1} cy={my + 1} r={5} fill="#f59e0b" stroke="#ffffff" strokeWidth={1.5} />}
                                    {(isNumbered(it) || p.w > DOT_W) && (
                                      <text x={p.x} y={my + MARK_H / 2 + 4} textAnchor="middle" fontSize={12} fontWeight={600} fill="#ffffff">{isNumbered(it) ? it.n : it.label}</text>
                                    )}
                                  </g>
                                );
                              })}
                            </>
                          )}
                          {r.kind === 'med' && (
                            <>
                              <line x1={LABEL_W} x2={w - 8} y1={r.y + 2} y2={r.y + 2} stroke="#e2e8f0" strokeWidth={1} />
                              {r.items.filter(inView).map((it) => {
                                const x1 = Math.max(lo, layout.xOf(it.date));
                                const x2 = Math.min(hi, it.endDate ? layout.xOf(it.endDate) : hi);
                                const bw = Math.max(10, x2 - x1);
                                const by = r.y + 5 + (r.sub.get(it.id) ?? 0) * (BAR_H + BAR_GAP);
                                const on = lit.has(it.id);
                                const dim = focusOn && !on;
                                const clip = `clip-${it.id.replace(/[^a-zA-Z0-9]/g, '')}`;
                                return (
                                  <g
                                    key={it.id}
                                    {...handlers(it)}
                                    aria-label={`Medication: ${it.label}, from ${it.date}${it.endDate ? ` to ${it.endDate}` : ', ongoing'}`}
                                    opacity={dim ? 0.25 : 1}
                                    className="cursor-pointer outline-none focus-visible:[&>rect:first-child]:stroke-blue-700"
                                  >
                                    <clipPath id={clip}><rect x={x1} y={by} width={bw} height={BAR_H} /></clipPath>
                                    <rect x={x1 - 2} y={by - 2} width={bw + 4} height={BAR_H + 4} rx={7} fill="none" stroke={on ? '#0f172a' : 'transparent'} strokeWidth={multi ? 3 : 2} />
                                    <rect x={x1} y={by} width={bw} height={BAR_H} rx={5} fill={C_CLIN} />
                                    {!it.endDate && <path d={`M${x1 + bw - 2} ${by + 4} l5 ${BAR_H / 2 - 4} l-5 ${BAR_H / 2 - 4}`} fill="none" stroke="#fff" strokeWidth={2} opacity={0.9} />}
                                    {bw < it.label.length * 6.6 + 14 ? (
                                      x1 - 8 - it.label.length * 6.6 > lo ? (
                                        <text x={x1 - 8} y={by + BAR_H / 2 + 4} textAnchor="end" fontSize={11} fontWeight={600} fill={C_CLIN}>{it.label}</text>
                                      ) : (
                                        <text x={x2 + 8} y={by + BAR_H / 2 + 4} fontSize={11} fontWeight={600} fill={C_CLIN}>{it.label}</text>
                                      )
                                    ) : (
                                      <text clipPath={`url(#${clip})`} x={x1 + 8} y={by + BAR_H / 2 + 4} fontSize={11} fontWeight={600} fill="#ffffff">{it.label}</text>
                                    )}
                                  </g>
                                );
                              })}
                            </>
                          )}
                        </>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          </>
        )}
      </div>

      {hover && <HoverCard it={hover.it} x={hover.x} y={hover.y} flags={flagsById.get(hover.it.id) ?? []} />}
    </section>
  );
}

/** Large, instant hover card for timeline marks (visits first of all — owner request). */
function HoverCard({ it, x, y, flags }: { it: TimelineItem; x: number; y: number; flags: ReadingFlag[] }) {
  const W = 320;
  const left = Math.min(Math.max(8, x + 14), window.innerWidth - W - 8);
  const below = y < 160;
  const top = below ? y + 18 : y - 12;
  const color = LANE_COLOR[it.lane];
  const high = it.lane === 'lab' && it.refHigh !== null && it.value !== null && it.value > it.refHigh;
  const detail =
    it.lane === 'lab' ? `${it.value ?? ''} ${it.unit ?? ''}${it.refHigh !== null ? ` · ref ≤ ${it.refHigh}` : ''}`
    : it.lane === 'medication' ? `${it.date} → ${it.endDate ?? 'ongoing'}`
    : it.lane === 'encounter' ? it.label
    : it.n !== null ? `Report ${it.n}` : it.modality ?? it.label;
  const hint = it.lane === 'encounter' ? 'Click to open the visit note' : it.lane === 'lab' ? 'Click to see the trend' : 'Click to open';
  return (
    <div
      role="tooltip"
      style={{ position: 'fixed', left, top, width: W, transform: below ? undefined : 'translateY(-100%)', zIndex: 50 }}
      className="pointer-events-none rounded-lg border border-slate-300 bg-white px-3 py-2 shadow-lg"
    >
      <div className="flex items-center gap-2 text-[13px] font-semibold" style={{ color }}>
        <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: color }} aria-hidden />
        {LANE_NAME[it.lane]} · {it.date}
        {it.synthetic && <span className="ml-auto rounded-full border border-violet-300 bg-violet-50 px-1.5 text-[11px] font-semibold text-violet-800">Synthetic</span>}
      </div>
      <div className="mt-0.5 text-[15px] font-semibold leading-snug text-slate-900">{it.title}</div>
      {detail && detail !== it.title && (
        <div className={cn('text-[14px] leading-snug', high ? 'font-bold text-violet-900' : 'text-slate-700')}>
          {detail}{high ? ' · above reference' : ''}
        </div>
      )}
      {flags.length > 0 && (
        <div className="mt-1.5 rounded-md border border-amber-400 bg-amber-50 px-2 py-1 text-[13px] text-amber-950">
          <div className="font-semibold">Check before reading · {flags.length}</div>
          <ul className="list-disc pl-4 leading-snug">{flags.map((f) => <li key={f.id}>{f.title}</li>)}</ul>
        </div>
      )}
      <div className="mt-1 text-[12px] text-slate-500">{hint} · Shift+click to add to the selection</div>
    </div>
  );
}

interface LabRowProps {
  row: Extract<Row, { kind: 'lab' }>;
  layout: { xOf: (iso: string) => number; hi: number };
  lit: Set<string>;
  focusOn: boolean;
  handlers: (it: TimelineItem) => Record<string, unknown>;
  tip: (it: TimelineItem) => string;
  inView: (it: TimelineItem) => boolean;
  label: (title: string) => React.ReactNode;
}

function LabRow({ row, layout, lit, focusOn, handlers, inView, label }: LabRowProps) {
  const allPts = row.items.filter((i) => i.value !== null);
  const pts = allPts.filter(inView);
  const ref = allPts[0]?.refHigh ?? null;
  const vals = allPts.map((i) => i.value as number);
  const all = ref !== null ? [...vals, ref] : vals;
  const vMin = Math.min(...all);
  const vMax = Math.max(...all);
  const span = vMax - vMin || 1;
  const top = row.y + 5;
  const bottom = row.y + row.h - 5;
  const yOf = (v: number) => bottom - ((v - vMin) / span) * (bottom - top);
  const xy = pts.map((i) => ({ it: i, x: layout.xOf(i.date), y: yOf(i.value as number) }));
  const unit = allPts[0]?.unit ?? '';
  const synth = allPts.some((i) => i.synthetic);
  const labTip = `${row.name}${unit ? ` (${unit})` : ''}${ref !== null ? ` · ref ≤ ${ref}` : ''}${synth ? ' · synthetic' : ''}`;
  return (
    <>
      {label(labTip)}
      {ref !== null && (
        <>
          <line x1={LABEL_W} x2={layout.hi} y1={yOf(ref)} y2={yOf(ref)} stroke="#94a3b8" strokeWidth={1} strokeDasharray="4 4" />
        </>
      )}
      <polyline points={xy.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke={C_CLIN} strokeWidth={2} strokeOpacity={0.55} />
      {xy.map(({ it, x, y }) => {
        const high = it.refHigh !== null && (it.value as number) > it.refHigh;
        const on = lit.has(it.id);
        const dim = focusOn && !on;
        return (
          <g
            key={it.id}
            {...handlers(it)}
            aria-label={`Lab: ${it.label} ${it.value} ${it.unit ?? ''}${high ? ' (above reference)' : ''}, ${it.date}`}
            opacity={dim ? 0.25 : 1}
            className="cursor-pointer outline-none focus-visible:[&>circle:first-child]:stroke-blue-700"
          >
            <circle cx={x} cy={y} r={9} fill="transparent" stroke="transparent" strokeWidth={3} />
            {on && <circle cx={x} cy={y} r={8} fill="none" stroke="#0f172a" strokeWidth={2} />}
            <circle cx={x} cy={y} r={high ? 4.5 : 3.5} fill={high ? C_CLIN : '#ffffff'} stroke={C_CLIN} strokeWidth={2} />
            {(high || xy.length <= 6) && <text x={x + 8} y={y + 4} fontSize={11} fontWeight={high ? 800 : 500} fill={high ? '#4c1d95' : '#334155'}>{it.value}</text>}
          </g>
        );
      })}
    </>
  );
}

function LanesMenu({ present, lanes, onToggle }: { present: Lane[]; lanes: Lane[]; onToggle: (l: Lane) => void }) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div ref={boxRef} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="true"
        data-demo="lanes-button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-7 items-center gap-1 rounded-full border border-slate-400 bg-white px-2.5 text-sm font-semibold hover:bg-slate-50"
      >
        Lanes <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <div role="group" aria-label="Timeline lanes" className="absolute left-0 top-9 z-20 flex w-44 flex-col gap-0.5 rounded-lg border border-slate-300 bg-white p-2 shadow-lg">
          {present.map((l) => (
            <label key={l} className="flex min-h-8 cursor-pointer items-center gap-2 rounded px-1 text-sm hover:bg-slate-50">
              <input type="checkbox" checked={lanes.includes(l)} data-demo={`lane-${l}`} onChange={() => onToggle(l)} />
              <span aria-hidden className="inline-block size-2.5 rounded-full" style={{ background: LANE_COLOR[l] }} />
              {LANE_NAME[l]}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
