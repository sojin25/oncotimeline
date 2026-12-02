import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Chat } from '@/components/Chat';
import { ImagePane, TextPane } from '@/components/Panes';
import { Timeline, timelineContentHeight } from '@/components/Timeline';
import { aiBlocked, useAppStore } from '@/store/useAppStore';

/** Thin bar above the timeline: back link, patient facts, AI Focus (F-19). */
function PatientBar() {
  const timeline = useAppStore((s) => s.timeline);
  const apply = useAppStore((s) => s.applyUiAction);
  const patientId = useAppStore((s) => s.patientId);
  const summary = useAppStore((s) => s.patients.find((p) => p.id === patientId));
  const focusOn = useAppStore((s) => s.focus !== null);
  const focusBusy = useAppStore((s) => s.focusBusy);
  const canFocus = useAppStore((s) => s.panes.imageItemIds.length === 2 || s.selectedItemId !== null);
  const blocked = useAppStore(aiBlocked);
  const toggleFocus = useAppStore((s) => s.toggleFocus);
  const p = timeline?.patient ?? summary;
  const count = (lane: string) => timeline?.items.filter((i) => i.lane === lane).length ?? 0;
  const synthetic = timeline?.items.some((i) => i.synthetic) ?? false;
  const facts = p
    ? [p.mainDiagnosis ?? 'Not recorded', `${p.studyCount} imaging`, `${p.reportCount} reports`, p.source === 'siim' ? 'SIIM synthetic patient' : 'Synthea synthetic patient']
    : [];
  return (
    <nav aria-label="Patient" className="flex h-9 shrink-0 items-center gap-3 rounded-xl border border-slate-300 bg-white px-2">
      <button
        type="button"
        onClick={() => apply({ type: 'open_list' })}
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-slate-400 bg-white px-2.5 text-sm font-semibold hover:bg-slate-50"
      >
        <ArrowLeft size={14} aria-hidden /> All patients
      </button>
      <div className="shrink-0 text-lg font-bold">{p?.name ?? '…'}</div>
      <div className="min-w-0 flex-1 truncate text-sm text-slate-600" title={[...facts, p?.hasClinical ? `${count('encounter')} visits · ${count('lab')} lab results · ${count('medication')} medications` : ''].join(' · ')}>
        {facts.join(' · ')}
        {synthetic && <span className="ml-2 font-semibold text-violet-700">Synthetic = demo data we added</span>}
      </div>
      <Button
        variant={focusOn ? 'pillActive' : 'pillOutline'}
        className="h-7 min-h-7 shrink-0 px-3 text-sm"
        disabled={focusBusy || (!focusOn && (!canFocus || blocked))}
        title={blocked && !focusOn ? 'AI limit reached for this patient' : undefined}
        onClick={() => void toggleFocus()}
      >
        <Sparkles size={16} aria-hidden />
        {focusBusy ? 'Thinking…' : focusOn ? 'AI Focus: on' : 'AI Focus'}
      </Button>
    </nav>
  );
}

const SPLIT_H = 6;
const MIN_TL = 180;
const MIN_PANES = 160;
const DEFAULT_FRAC = 0.45;
const MAX_FRAC = 0.55;

export function PatientScreen() {
  const items = useAppStore((s) => s.timeline?.items);
  const lanes = useAppStore((s) => s.lanes);
  const comparing = useAppStore((s) => s.panes.imageItemIds.length === 2);
  const colRef = useRef<HTMLDivElement>(null);
  const [colH, setColH] = useState(600);
  const [barH, setBarH] = useState(36);
  const [tlPx, setTlPx] = useState<number | null>(null); // null = default 45%
  const drag = useRef<{ y: number; h: number } | null>(null);

  useEffect(() => {
    const el = colRef.current;
    if (!el) return;
    const measure = () => { setColH(el.clientHeight); setBarH((el.firstElementChild as HTMLElement | null)?.offsetHeight ?? 36); };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const avail = Math.max(MIN_TL, colH - barH - SPLIT_H - 16); // 16 = two flex gaps of 8px
  const clamp = (v: number) => Math.min(Math.max(MIN_TL, avail - MIN_PANES), Math.max(MIN_TL, v));
  // Default: fit the lanes, but never more than 55% of the height (the lane list scrolls inside); 45% while loading.
  const fit = items ? Math.min(timelineContentHeight(items, lanes), avail * MAX_FRAC) : avail * DEFAULT_FRAC;
  const tlH = clamp(tlPx ?? Math.max(avail * DEFAULT_FRAC, fit));

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_380px] gap-3 px-3 py-2">
      <main ref={colRef} className="flex min-h-0 min-w-0 flex-col gap-2">
        <PatientBar />
        <div className="shrink-0" style={{ height: tlH }}>
          <Timeline />
        </div>
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize timeline and panes. Double-click to reset."
          title="Drag to resize · double-click to reset"
          onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, h: tlH }; }}
          onPointerMove={(e) => { const d = drag.current; if (d) setTlPx(clamp(d.h + e.clientY - d.y)); }}
          onPointerUp={() => { drag.current = null; }}
          onPointerCancel={() => { drag.current = null; }}
          onDoubleClick={() => setTlPx(null)}
          className="group -my-0.5 flex shrink-0 cursor-row-resize touch-none items-center justify-center"
          style={{ height: SPLIT_H }}
        >
          <div className="h-1 w-16 rounded-full bg-slate-300 group-hover:bg-slate-500" />
        </div>
        <div className={`grid min-h-0 flex-1 grid-cols-1 gap-3 ${comparing ? 'md:grid-cols-[3fr_2fr]' : 'md:grid-cols-2'}`}>
          <ImagePane />
          <TextPane />
        </div>
      </main>
      <Chat scope="patient" />
    </div>
  );
}
