import { useEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DAY, MIN_SPAN, rangeLabel, type View } from '@/lib/timeRange';
import type { Lane, TimelineItem } from '@/types/api';

const PERIODS: { label: string; days: number }[] = [
  { label: '1Y', days: 365 }, { label: '6M', days: 182 }, { label: '3M', days: 91 }, { label: '1M', days: 30 },
];

const pill = 'inline-flex h-7 min-w-7 items-center justify-center rounded-full border px-2.5 text-sm font-semibold disabled:opacity-40';

interface ToolbarProps {
  view: View;
  ext: View;
  isAll: boolean;
  centerMs: number;                       // selected item, else the latest item
  setView: (from: number, to: number) => void;
}

export function TimeToolbar({ view, ext, isAll, centerMs, setView }: ToolbarProps) {
  const span = view.max - view.min;
  const mid = (view.min + view.max) / 2;
  const zoom = (f: number) => {
    const c = isAll ? centerMs : mid;
    setView(c - (span * f) / 2, c + (span * f) / 2);
  };
  return (
    <div className="flex shrink-0 items-center gap-1.5" role="group" aria-label="Timeline zoom" title="Ctrl+wheel zooms · Shift+wheel or drag moves · drag the dates to zoom to a period · Shift+click selects several items">
      <button type="button" aria-pressed={isAll} onClick={() => setView(ext.min, ext.max)} className={cn(pill, isAll ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-400 bg-white hover:bg-slate-50')}>All</button>
      {PERIODS.map((p) => (
        <button
          key={p.label}
          type="button"
          onClick={() => setView(centerMs - (p.days * DAY) / 2, centerMs + (p.days * DAY) / 2)}
          className={cn(pill, 'border-slate-400 bg-white hover:bg-slate-50')}
        >
          {p.label}
        </button>
      ))}
      <button type="button" aria-label="Zoom out" disabled={isAll} onClick={() => zoom(2)} className={cn(pill, 'border-slate-400 bg-white hover:bg-slate-50')}><Minus size={16} aria-hidden /></button>
      <button type="button" aria-label="Zoom in" disabled={span <= MIN_SPAN * 1.01} onClick={() => zoom(0.5)} className={cn(pill, 'border-slate-400 bg-white hover:bg-slate-50')}><Plus size={16} aria-hidden /></button>
      <div className="ml-1 whitespace-nowrap text-sm text-slate-700" aria-live="polite">{isAll ? 'All · ' : ''}{rangeLabel(view)}</div>
    </div>
  );
}

const BAND: Record<Lane, number> = { imaging: 0, report: 1, pathology: 1, diagnosis: 2, encounter: 3, lab: 3, medication: 3 };
const BAND_COLOR = ['#1d4ed8', '#475569', '#0f766e', '#6d28d9'];
const MM_H = 22;

interface MinimapProps {
  items: TimelineItem[];
  ext: View;
  view: View;
  setView: (from: number, to: number) => void;
}

/** Inline overview, fills the remaining width of the toolbar row. */
export function Minimap({ items, ext, view, setView }: MinimapProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(240);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(60, el.clientWidth)));
    ro.observe(el);
    setW(Math.max(60, el.clientWidth));
    return () => ro.disconnect();
  }, []);
  const x0 = 0;
  const x1 = w;
  type Mode = 'pan' | 'left' | 'right' | 'brush';
  const drag = useRef<{ mode: Mode; x: number; min: number; max: number } | null>(null);
  const lastTap = useRef<{ t: number; x: number } | null>(null);
  const [brush, setBrush] = useState<{ a: number; b: number } | null>(null);
  const eSpan = ext.max - ext.min;
  const xOf = (ms: number) => x0 + ((ms - ext.min) / eSpan) * (x1 - x0);
  const tOf = (x: number) => ext.min + ((x - x0) / (x1 - x0)) * eSpan;
  const localX = (e: React.PointerEvent<SVGElement>) => e.clientX - e.currentTarget.getBoundingClientRect().left;
  const fx = xOf(view.min);
  const fw = Math.max(6, xOf(view.max) - fx);
  const whole = view.min <= ext.min && view.max >= ext.max; // frame covers the strip: no empty strip to brush on, so brush anyway
  const EDGE = 4;

  const down = (e: React.PointerEvent<SVGSVGElement>) => {
    const x = localX(e);
    let mode: Mode;
    if (whole) mode = 'brush';
    else if (Math.abs(x - fx) <= EDGE) mode = 'left';
    else if (Math.abs(x - (fx + fw)) <= EDGE) mode = 'right';
    else if (x > fx && x < fx + fw) mode = 'pan';
    else mode = 'brush';
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { mode, x, min: view.min, max: view.max };
    if (mode === 'brush') setBrush({ a: x, b: x });
  };
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    const x = Math.min(x1, Math.max(x0, localX(e)));
    if (!d) return;
    if (d.mode === 'pan') {
      const dt = ((x - d.x) / (x1 - x0)) * eSpan;
      setView(d.min + dt, d.max + dt);
    } else if (d.mode === 'left') {
      const t = tOf(x);
      setView(Math.min(t, d.max - MIN_SPAN), d.max);
    } else if (d.mode === 'right') {
      const t = tOf(x);
      setView(d.min, Math.max(t, d.min + MIN_SPAN));
    } else setBrush({ a: d.x, b: x });
  };
  const up = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    drag.current = null;
    setBrush(null);
    if (!d) return;
    const x = Math.min(x1, Math.max(x0, localX(e)));
    // Double-click = All. Detected here (two quick taps without dragging) because pointer capture can swallow the dblclick event.
    if (Math.abs(x - d.x) <= 4) {
      const prev = lastTap.current;
      if (prev && e.timeStamp - prev.t < 400 && Math.abs(x - prev.x) <= 6) {
        lastTap.current = null;
        setView(ext.min, ext.max);
        return;
      }
      lastTap.current = { t: e.timeStamp, x };
    }
    if (d.mode !== 'brush') return;
    if (Math.abs(x - d.x) > 4) {
      setView(tOf(Math.min(x, d.x)), tOf(Math.max(x, d.x)));
    } else {
      // a click outside the frame centers the view there
      const c = tOf(x);
      const half = (view.max - view.min) / 2;
      setView(c - half, c + half);
    }
  };
  const cursorFor = (e: React.PointerEvent<SVGSVGElement>) => {
    if (drag.current) return;
    const x = localX(e);
    const edge = !whole && (Math.abs(x - fx) <= EDGE || Math.abs(x - (fx + fw)) <= EDGE);
    e.currentTarget.style.cursor = edge ? 'ew-resize' : !whole && x > fx && x < fx + fw ? 'grab' : 'crosshair';
  };
  return (
    <div ref={boxRef} className="min-w-[60px] flex-1">
      <svg
        width={w} height={MM_H} role="group" aria-label="Overview of the whole record. Drag to choose a range, drag the frame edges to resize, double-click for All." className="block touch-none"
        onPointerDown={down}
        onPointerMove={(e) => { move(e); cursorFor(e); }}
        onPointerUp={up}
        onPointerCancel={() => { drag.current = null; setBrush(null); }}
        onDoubleClick={() => setView(ext.min, ext.max)}
      >
        <title>Overview: drag to choose a range · drag the frame edges to resize · drag inside the frame to move · double-click for All</title>
        <rect x={x0} y={0} width={x1 - x0} height={MM_H} rx={3} fill="#f1f5f9" />
        {items.map((it) => {
          const b = BAND[it.lane];
          const a = xOf(Date.parse(it.date));
          const e2 = it.endDate ? xOf(Date.parse(it.endDate)) : it.lane === 'medication' ? x1 : a;
          return <rect key={it.id} x={a - 1} y={2 + b * 5} width={Math.max(2, e2 - a + 2)} height={4} fill={BAND_COLOR[b]} pointerEvents="none" />;
        })}
        <rect
          data-testid="minimap-frame"
          x={fx} y={0.5} width={fw} height={MM_H - 1} rx={4}
          fill="#2563eb" fillOpacity={0.14} stroke="#1d4ed8" strokeWidth={2} pointerEvents="none"
        />
        {!whole && (
          <>
            <rect data-testid="minimap-handle-left" x={fx - 3} y={0} width={6} height={MM_H} rx={2} fill="#1d4ed8" fillOpacity={0.5} pointerEvents="none" />
            <rect data-testid="minimap-handle-right" x={fx + fw - 3} y={0} width={6} height={MM_H} rx={2} fill="#1d4ed8" fillOpacity={0.5} pointerEvents="none" />
          </>
        )}
        {brush && Math.abs(brush.b - brush.a) > 2 && (
          <rect x={Math.min(brush.a, brush.b)} y={0.5} width={Math.abs(brush.b - brush.a)} height={MM_H - 1} fill="#2563eb" fillOpacity={0.3} stroke="#1d4ed8" strokeWidth={1.5} pointerEvents="none" />
        )}
      </svg>
    </div>
  );
}
