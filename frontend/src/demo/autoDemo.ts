// Auto demo: a fake cursor drives the real UI (real click / wheel / input events), step by step, with captions.
// Targets are found through data-demo attributes. Every wait has a timeout; a missing target skips its step.
import { useAppStore, ALL_LANES } from '@/store/useAppStore';
import { useDemoStore } from '@/demo/useDemoStore';

const PATIENT_ID = 'siimandy';
/** The follow-up question. Its answer is replayed from the recording in the public demo (key = lower-cased text). */
export const DEMO_QUESTION = 'How has the tumor responded to treatment?';

class Stopped extends Error {}

let controller: AbortController | null = null;

const demo = () => useDemoStore.getState();
const app = () => useAppStore.getState();

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Stopped()); return; }
    const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(new Stopped()); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Poll until cond() is truthy. Returns false on timeout (the caller carries on). */
async function waitFor(cond: () => unknown, timeoutMs: number, signal: AbortSignal): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (cond()) return true;
    if (Date.now() > end) return false;
    await sleep(100, signal);
  }
}

const q = (sel: string): HTMLElement | SVGElement | null => document.querySelector(sel);

async function find(sel: string, signal: AbortSignal, timeoutMs = 8000): Promise<HTMLElement | SVGElement | null> {
  await waitFor(() => { const e = q(sel); return e && e.getBoundingClientRect().width > 0; }, timeoutMs, signal);
  const el = q(sel);
  return el && el.getBoundingClientRect().width > 0 ? el : null;
}

function centre(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

async function moveTo(el: Element, signal: AbortSignal, shift = false): Promise<void> {
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const { x, y } = centre(el);
  const glide = demo().glideMs;
  useDemoStore.setState((s) => ({ cursor: { ...s.cursor, x, y, visible: true, shift } }));
  await sleep(glide + 120, signal);
}

/** Move the cursor to the element, then click it with real events. */
async function click(el: Element, signal: AbortSignal, shift = false): Promise<void> {
  await moveTo(el, signal, shift);
  if (shift) await sleep(350, signal); // let the "Shift" badge be seen before the click
  useDemoStore.setState((s) => ({ cursor: { ...s.cursor, clicks: s.cursor.clicks + 1 } }));
  await sleep(120, signal);
  const { x, y } = centre(el);
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, shiftKey: shift, button: 0 }));
  await sleep(250, signal);
  if (shift) useDemoStore.setState((s) => ({ cursor: { ...s.cursor, shift: false } }));
}

async function clickSel(sel: string, signal: AbortSignal, shift = false): Promise<boolean> {
  const el = await find(sel, signal);
  if (!el) { console.warn('[autodemo] target missing:', sel); return false; }
  await click(el, signal, shift);
  return true;
}

async function typeInto(input: HTMLInputElement, text: string, signal: AbortSignal): Promise<void> {
  // React tracks the value itself: use the native setter, then fire a real input event.
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  for (let i = 1; i <= text.length; i++) {
    setter.call(input, text.slice(0, i));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(55, signal);
  }
}

const caption = (text: string) => useDemoStore.setState({ caption: text });

const chatIdle = () => !app().chatBusy;

/** Wait for the answer that was just asked for: it starts synchronously on click, then finishes when chatBusy drops. */
async function waitAnswer(signal: AbortSignal, timeoutMs: number): Promise<boolean> {
  await sleep(300, signal);
  return waitFor(chatIdle, timeoutMs, signal);
}

async function steps(signal: AbortSignal): Promise<void> {
  const t0 = performance.now();
  const mark = (name: string) => console.info(`[autodemo] ${name} @ ${Math.round(performance.now() - t0)} ms`);

  // Start from the patient list (also for Replay).
  if (app().screen !== 'list') app().applyUiAction({ type: 'open_list' });
  await waitFor(() => app().patients.length > 0 && q('[data-demo^="patient-"]'), 15000, signal);
  const startEl = q('body')!;
  useDemoStore.setState((s) => ({ cursor: { ...s.cursor, x: startEl.clientWidth * 0.55, y: startEl.clientHeight * 0.75, visible: true, shift: false } }));
  mark('start');

  // 0. Search across all patients (first example), then open a patient from the filtered table.
  app().applyUiAction({ type: 'clear_filter' });
  useAppStore.setState((s) => ({ messages: { ...s.messages, list: [] } }));
  caption('Search all patients in plain language');
  await sleep(1500, signal);
  if (await clickSel('[data-demo="search-example-0"]', signal)) {
    await waitAnswer(signal, 60000);
    await waitFor(() => app().filter !== null, 1500, signal); // an unrecorded question leaves the full list
    mark('search answered');
    await sleep(3500, signal);
  }

  // 1. Open a patient.
  caption('Open a patient from the matches');
  await sleep(800, signal);
  if (!(await clickSel(`[data-demo="patient-${PATIENT_ID}"]`, signal))) return;
  caption('Open a patient — a cited summary of the whole record is ready');
  await waitFor(() => app().timeline !== null && app().panes.imageItemIds.length > 0, 20000, signal);
  await waitAnswer(signal, 90000);
  mark('patient opened, summary ready');
  // The latest scan is open and has reading flags: its window opens by itself once the answer is done.
  const dlg = await find('[data-demo="flag-dialog"]', signal, 3000);
  if (dlg) {
    caption('Before reading: the record flags what can confound FDG uptake');
    mark('reading flags');
    await sleep(4000, signal);
    await clickSel('[data-demo="flag-close"]', signal);
    await sleep(500, signal);
  } else {
    await sleep(3000, signal);
  }

  // 2. Lanes.
  caption('Hide and show lanes');
  if (await clickSel('[data-demo="lanes-button"]', signal)) {
    await sleep(700, signal);
    for (const lane of ['lab', 'medication']) {
      await clickSel(`[data-demo="lane-${lane}"]`, signal);
      await sleep(700, signal);
    }
    await sleep(500, signal);
    for (const lane of ['lab', 'medication']) {
      await clickSel(`[data-demo="lane-${lane}"]`, signal);
      await sleep(400, signal);
    }
    await clickSel('[data-demo="lanes-button"]', signal); // close the menu
  }
  mark('lanes');
  await sleep(1200, signal);

  // 3. Open a scan.
  // The latest PET/CT is the scan with reading flags. Fall back to the first imaging mark.
  caption('Click a scan: images bottom-left, report bottom-right');
  const petSel = '[data-demo="item"][data-lane="imaging"][data-label="PET/CT"]';
  await find(petSel, signal, 2500);
  const pets = document.querySelectorAll<HTMLElement | SVGElement>(petSel);
  const scan = pets.length > 0 ? pets[pets.length - 1]! : await find('[data-demo="item"][data-lane="imaging"]', signal);
  if (scan) {
    await click(scan, signal);
    await waitFor(() => q('[data-demo="image-viewer"] img') && (q('[data-demo="image-viewer"] img') as HTMLImageElement).complete, 15000, signal);
    mark('scan opened');
    await sleep(3000, signal);
  }

  // 4. Scroll through slices (real wheel events on the viewer).
  caption('Scroll through slices');
  const viewer = await find('[data-demo="image-viewer"]', signal, 3000);
  if (viewer) {
    await moveTo(viewer, signal);
    const wheel = async (dy: number, n: number) => {
      for (let i = 0; i < n; i++) {
        const { x, y } = centre(viewer);
        viewer.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: dy, clientX: x, clientY: y }));
        await sleep(320, signal);
      }
    };
    await wheel(100, 8);
    await sleep(700, signal);
    await wheel(-100, 12);
    await sleep(900, signal);
  }
  mark('slices');

  // 5. Select Imaging + Reports, then Summarize.
  caption('Shift-click Imaging and Reports, then Summarize');
  await sleep(800, signal);
  // The first click replaces the selection (so the result does not depend on what was open), the second adds with Shift.
  await clickSel('[data-demo="lane-label-imaging"]', signal);
  await sleep(500, signal);
  await clickSel('[data-demo="lane-label-report"]', signal, true);
  await sleep(1200, signal);
  if (await clickSel('[data-demo="summarize"]', signal)) {
    await waitAnswer(signal, 90000);
    caption('The imaging course and the current status, with sources');
    mark('selection summarized');
    await sleep(4500, signal);
    // Section 3 exists only when the recorded answer has superseded rows (older recordings: skipped).
    const sup = q('[data-demo="superseded"]');
    if (sup) {
      caption('Earlier statements that later records replaced are struck through');
      sup.scrollIntoView({ block: 'center' });
      mark('superseded');
      await sleep(2500, signal);
    }
  }

  // 6. Follow-up question.
  caption('Ask a follow-up question');
  const input = (await find('[data-demo="chat-input"]', signal)) as HTMLInputElement | null;
  if (input) {
    await click(input, signal);
    input.focus();
    await typeInto(input, DEMO_QUESTION, signal);
    await sleep(800, signal);
    if (await clickSel('[data-demo="chat-send"]', signal)) {
      await waitAnswer(signal, 90000);
      mark('answer');
      await sleep(4000, signal);
    }
  }

  // 7. Rules: clinicians can add their own (the list only; nothing is proposed or saved).
  caption('Clinicians can add their own rules in plain language');
  if (await clickSel('[data-demo="rules-button"]', signal)) {
    await find('[data-demo="rules-dialog"]', signal, 3000);
    mark('rules window');
    await sleep(3000, signal);
    await clickSel('[data-demo="rules-close"]', signal);
    await sleep(500, signal);
  }

  // 8. End.
  useDemoStore.setState((s) => ({ cursor: { ...s.cursor, visible: false } }));
  caption("That's OncoTimeline");
  mark('end');
}

function restore(): void {
  const a = app();
  if (a.screen === 'patient' && a.lanes.length !== ALL_LANES.length) a.applyUiAction({ type: 'set_timeline_lanes', lanes: ALL_LANES });
}

export function stopAutoDemo(): void {
  controller?.abort();
}

export async function startAutoDemo(): Promise<void> {
  if (controller) return;
  const c = new AbortController();
  controller = c;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  useDemoStore.setState({ status: 'running', caption: '', glideMs: reduce ? 0 : 800 });

  // A real user action ends the demo. Our own events are not trusted, so they are ignored here.
  const isControl = (e: Event) => e.target instanceof Element && e.target.closest('[data-demo-control]') !== null;
  const onPointer = (e: Event) => { if (e.isTrusted && !isControl(e)) c.abort(); };
  const onKey = (e: KeyboardEvent) => { if (e.isTrusted && (e.key === 'Escape' || !isControl(e))) c.abort(); };
  // Real wheel input also ends the demo (its own synthetic wheel events are not trusted).
  const onWheel = (e: Event) => { if (e.isTrusted && !isControl(e)) c.abort(); };
  window.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('wheel', onWheel, { capture: true, passive: true });
  window.addEventListener('keydown', onKey, true);

  let finished = false;
  try {
    await steps(c.signal);
    finished = true;
  } catch (e) {
    if (!(e instanceof Stopped)) console.error('[autodemo]', e);
  } finally {
    window.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('wheel', onWheel, true);
    window.removeEventListener('keydown', onKey, true);
    controller = null;
    restore();
    useDemoStore.setState((s) => ({ status: finished ? 'done' : 'idle', caption: finished ? "That's OncoTimeline" : '', cursor: { ...s.cursor, visible: false, shift: false } }));
  }
}
