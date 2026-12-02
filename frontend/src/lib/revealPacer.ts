// Replayed answers (recorded demo, or "cached, $0" in the real app) arrive all at once. This pacer sits between the
// stream and the chat message and hands the events on little by little, so the answer fills in top to bottom like a
// live one: words of text, citation chips after their sentence, the Summarize sections in order, table rows one by one.
// It uses the same message updates as live streaming (no second renderer). A live answer is not delayed: the pacer only
// paces when the stream says "cached" (meta.cached) or the whole app is the recorded demo.
import type { ChatEvent, FocusPoint, SelectionSummary } from '@/types/api';

type Kind = 'message' | 'summary' | 'summarize';

/** Target total time for a long answer; shorter answers take less (about 60 characters per second, at least 1.2 s). */
const TARGET_S: Record<Kind, number> = { summary: 5, summarize: 8, message: 4 };
const CPS = 60;
const TICK_MS = 40;
/** How long to wait for the first sign of "cached" before treating the stream as live. */
const DECIDE_MS = 600;

const TOKEN = /\[\[[^\]]*\]\]\s*|\S+\s*/g;

const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

interface Unit { w: number; run: () => void }

let activeSkip: (() => void) | null = null;
/** Show the rest of the answer being revealed right now (click on the answer, Esc). */
export function skipReveal(): void { activeSkip?.(); }

function pointSteps(cur: SelectionSummary, key: 'course' | 'lookAt' | 'suggestions', p: FocusPoint, out: { r: SelectionSummary; w: number }[]): SelectionSummary {
  const tokens = p.text.match(TOKEN) ?? [p.text];
  let acc = '';
  let next = cur;
  tokens.forEach((t, i) => {
    acc += t;
    const last = i === tokens.length - 1;
    const pt: FocusPoint = { ...p, text: acc, citeIds: last ? p.citeIds : [] };
    next = { ...cur, [key]: [...cur[key], pt] };
    out.push({ r: next, w: t.length + (last ? 8 * p.citeIds.length : 0) });
  });
  if (tokens.length === 0) next = { ...cur, [key]: [...cur[key], p] };
  return next;
}

/** The Summarize result as a list of growing copies of itself (same shape, so the normal view renders each one). */
export function selectionSteps(r: SelectionSummary): { r: SelectionSummary; w: number }[] {
  const out: { r: SelectionSummary; w: number }[] = [];
  let cur: SelectionSummary = { ...r, course: [], lookAt: [], superseded: [], rows: [], suggestions: [], clinicalHistory: '' };
  for (const p of r.course) cur = pointSteps(cur, 'course', p, out);
  for (const p of r.lookAt) cur = pointSteps(cur, 'lookAt', p, out);
  // 3 comes after 2 and before Details, row by row.
  for (const row of r.superseded ?? []) { cur = { ...cur, superseded: [...cur.superseded, row] }; out.push({ r: cur, w: 40 }); }
  for (const row of r.rows) { cur = { ...cur, rows: [...cur.rows, row] }; out.push({ r: cur, w: 25 }); }
  for (const p of r.suggestions) cur = pointSteps(cur, 'suggestions', p, out);
  out.push({ r, w: 10 });
  return out;
}

export interface Pacer {
  push: (e: ChatEvent) => void;
  /** Stop pacing and hand on everything now (used before an error is shown). */
  flush: () => void;
  /** Resolves when the last event has been handed on. */
  finish: () => Promise<void>;
}

export function createPacer(opts: { emit: (e: ChatEvent) => void; kind: Kind; recorded: boolean; stale: () => boolean }): Pacer {
  const { emit, kind } = opts;
  let mode: 'undecided' | 'live' | 'paced' = 'undecided';
  const queue: Unit[] = [];
  let buf = '';
  let total = 0;
  let budget = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let decideTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveDone: (() => void) | null = null;
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') flush(); };

  function end() {
    if (timer) clearInterval(timer);
    if (decideTimer) clearTimeout(decideTimer);
    timer = null; decideTimer = null;
    window.removeEventListener('keydown', onKey, true);
    if (activeSkip === flush) activeSkip = null;
    resolveDone?.();
    resolveDone = null;
  }

  function flush() {
    if (mode !== 'live') mode = 'live';
    takeBuf(true);
    while (queue.length) queue.shift()!.run();
    end();
  }

  function decide(m: 'live' | 'paced') {
    if (mode !== 'undecided') return;
    if (m === 'live' || reducedMotion()) { mode = 'live'; flush(); return; }
    mode = 'paced';
    window.addEventListener('keydown', onKey, true);
    activeSkip = flush;
    timer = setInterval(tick, TICK_MS);
  }

  function tick() {
    if (opts.stale()) { flush(); return; }
    const dur = Math.min(TARGET_S[kind], Math.max(1.2, total / CPS));
    budget += (total / dur) * (TICK_MS / 1000);
    while (queue.length) {
      const u = queue[0]!;
      if (u.w > 0 && budget <= 0) break;
      queue.shift();
      budget -= u.w;
      u.run();
    }
    if (queue.length === 0 && buf === '' && finishing) end();
  }

  function add(w: number, run: () => void) {
    if (mode === 'live') { run(); return; }
    total += w;
    queue.push({ w, run });
  }

  /** Cut complete words (and whole [[id]] marks) off the text buffer; the unfinished tail waits for more text. */
  function takeBuf(final: boolean) {
    while (buf !== '') {
      let m: RegExpExecArray | null;
      if (buf.startsWith('[[')) {
        m = /^\[\[[^\]]*\]\]\s*/.exec(buf);
        if (!m && !final) return;
      } else {
        m = /^(?:[^\s[]|\[(?!\[))+\s*/.exec(buf) ?? /^\s+/.exec(buf);
        if (m && !final && m[0].length === buf.length && !/\s$/.test(m[0])) return;
      }
      const tok = m ? m[0] : buf;
      buf = buf.slice(tok.length);
      add(tok.length, () => emit({ type: 'text', delta: tok }));
    }
  }

  let finishing = false;

  return {
    push(e) {
      if (mode === 'live') { emit(e); return; }
      if (mode === 'undecided' && opts.recorded) decide('paced');
      if (mode === 'undecided' && decideTimer === null) decideTimer = setTimeout(() => decide('live'), DECIDE_MS);
      if (e.type === 'text') { buf += e.delta; takeBuf(false); return; }
      takeBuf(true);
      if (e.type === 'selection_summary') {
        const steps = selectionSteps(e.result);
        steps.forEach((s) => add(s.w, () => emit({ type: 'selection_summary', result: s.r })));
      } else {
        add(0, () => emit(e));
      }
      if (e.type === 'meta') decide(e.meta.cached ? 'paced' : 'live');
      else if (e.type === 'done' || e.type === 'error') decide(mode === 'undecided' ? 'live' : 'paced');
    },
    flush,
    finish() {
      finishing = true;
      takeBuf(true);
      if (mode === 'undecided') decide('live');
      if (mode === 'live' || (queue.length === 0 && timer === null)) { end(); return Promise.resolve(); }
      return new Promise<void>((res) => { resolveDone = res; });
    },
  };
}
