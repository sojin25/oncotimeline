import { create } from 'zustand';
import * as api from '@/api/client';
import { DAY, isoOf, mainCluster } from '@/lib/timeRange';
import { createPacer } from '@/lib/revealPacer';
import { NOT_RECORDED_TEXT } from '@/api/recorded';
import type {
  ChatEvent, ChatRequest, FocusResult, Lane, LlmMeta, LlmProvider, PaneState, PatientSummary, PatientTimeline, SelectionSummary, TimelineItem, UiAction,
} from '@/types/api';

export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  tools: string[];
  errors: string[];
  cached: boolean;
  done: boolean;
  selection: SelectionSummary | null;
  focus: FocusResult | null;
}

export interface ListFilter { patientIds: string[]; queries: string[]; reasons: Record<string, string> }

export const ALL_LANES: Lane[] = ['imaging', 'report', 'pathology', 'diagnosis', 'encounter', 'lab', 'medication'];
export const CLINICAL_LANES: Lane[] = ['encounter', 'lab', 'medication'];

interface AppState {
  screen: 'list' | 'patient';
  patientId: string | null;
  patients: PatientSummary[];
  timeline: PatientTimeline | null;
  selectedItemId: string | null;
  selectedItemIds: string[];
  /** true when the user picked the selection on purpose (lane label, Shift+click, summary table); false for the single open study. */
  explicitSelection: boolean;
  panes: PaneState;
  lanes: Lane[];
  focus: FocusResult | null;
  focusBusy: boolean;
  filter: ListFilter | null;
  messages: { list: ChatMessage[]; patient: ChatMessage[] };
  chatBusy: boolean;
  epoch: number;
  loadError: string | null;
  timeRange: TimeRange | null;
  /** Model + spend for the current patient (null until known). */
  llmMeta: LlmMeta | null;
  /** Provider and on-prem flag of the saved LLM settings (null until known; real mode only). */
  llmProvider: LlmProvider | null;
  llmOnPrem: boolean;
  /** Set when the server refused for budget reasons: AI actions stay off for this patient. */
  budgetMessage: string | null;
  /** true when timeRange was set automatically on open (decision A); then Summarize ignores it */
  rangeAuto: boolean;

  applyUiAction: (action: UiAction) => void;
  setLlmInfo: (provider: LlmProvider, onPrem: boolean) => void;
  /** Re-read model + spend for the open patient (after Settings were saved). */
  refreshLlmMeta: () => Promise<void>;
  toggleMulti: (itemId: string) => void;
  /** Lane label click (F-80): select these items (replace), or with shift add/remove them. */
  selectItems: (ids: string[], shift: boolean) => void;
  clearMulti: () => void;
  loadPatients: () => Promise<void>;
  sendChat: (text: string, kind?: 'message' | 'summary' | 'summarize') => Promise<void>;
  /** List screen: a cross-patient search (POST /api/search). Shows the answer in the chat and filters the table. */
  sendSearch: (text: string) => Promise<void>;
  summarize: () => Promise<void>;
  /** Set the range to the 12 months ending at the anchor/latest item, then summarize. Returns false if it is still too big. */
  summarizeLast12Months: () => Promise<boolean>;
  /** Bumped to make the toolbar range controls flash briefly. */
  nudge: number;
  nudgeRange: () => void;
  toggleFocus: () => Promise<void>;
}

export type TimeRange = { from: string; to: string };

/** Items whose date (or medication period) touches the range. */
export function itemsInRange(items: TimelineItem[], r: TimeRange): TimelineItem[] {
  return items.filter((i) => i.date <= r.to && (i.endDate ?? i.date) >= r.from);
}

let msgSeq = 1;

export function reportIdOf(items: TimelineItem[], id: string): string | undefined {
  const it = items.find((i) => i.id === id);
  if (!it) return undefined;
  if (it.lane === 'report' || CLINICAL_LANES.includes(it.lane)) return it.id;
  return it.linkedIds.find((l) => l.startsWith('DiagnosticReport/'));
}

export interface SummarizeTarget {
  ids: string[];
  /** Effective size (N-18): non-lab items + distinct lab tests. Used for the 40 limit and shown on the button. */
  count: number;
  anchorId: string | null;
  /** Short text for the button: where the target came from. */
  note: string;
}

/**
 * Summarize target (F-81):
 *  1. several items selected (Shift or a lane label) -> exactly those
 *  2. a range the user chose (not the automatic opening range) -> visible-lane items in that range
 *  3. otherwise -> items in visible lanes dated up to the anchor study (the open study, else the newest imaging item)
 * anchorId = the open study if there is one, else the newest imaging item among the targets.
 */
export function summarizeTarget(items: TimelineItem[], lanes: Lane[], selectedItemIds: string[], panes: PaneState, userRange: TimeRange | null, explicit = false): SummarizeTarget {
  const byId = (id: string | undefined) => (id ? items.find((i) => i.id === id) : undefined);
  const visible = items.filter((i) => lanes.includes(i.lane));
  const open = byId(panes.imageItemIds[panes.imageItemIds.length - 1]);
  const newestImaging = (xs: TimelineItem[]) => [...xs].reverse().find((i) => i.lane === 'imaging');
  const labelOf = (i: TimelineItem | undefined) => (i ? `${i.label} ${i.date}` : '');

  let ids: string[];
  let note: string;
  let anchor: TimelineItem | undefined;
  if ((explicit && selectedItemIds.length >= 1) || selectedItemIds.length >= 2) {
    // An explicit selection is the target even with one item; its anchor is the newest imaging item among the targets (C2, C3).
    ids = selectedItemIds.filter((id) => byId(id));
    anchor = newestImaging(ids.map((id) => byId(id)!).sort((x, y) => x.date.localeCompare(y.date)));
    note = anchor ? ` selected · anchor ${labelOf(anchor)}` : ' selected';
  } else if (userRange) {
    const inR = itemsInRange(items, userRange).filter((i) => lanes.includes(i.lane));
    ids = inR.map((i) => i.id);
    anchor = open ?? newestImaging(inR);
    note = ' in range';
  } else {
    anchor = open ?? newestImaging(items.filter((i) => i.lane === 'imaging'));
    const upTo = anchor ? visible.filter((i) => i.date <= anchor!.date) : visible;
    ids = upTo.map((i) => i.id);
    note = anchor ? ` up to ${labelOf(anchor)}` : '';
  }
  return { ids, count: effectiveCount(items, ids), anchorId: anchor?.id ?? null, note };
}

/** Above this many items the server refuses to summarize (N-18). */
export const MAX_SUMMARIZE = 40;

/** Labs count once per test, not once per value (N-18). */
export function effectiveCount(items: TimelineItem[], ids: string[]): number {
  const set = new Set(ids);
  const labs = new Set<string>();
  let other = 0;
  for (const i of items) {
    if (!set.has(i.id)) continue;
    if (i.lane === 'lab') labs.add(i.label); else other++;
  }
  return other + labs.size;
}

/** The 12 months ending at the anchor study (or the newest visible item), and the visible-lane items in it. */
export function last12Months(items: TimelineItem[], lanes: Lane[], anchorId: string | null): { range: TimeRange; ids: string[]; count: number } | null {
  const visible = items.filter((i) => lanes.includes(i.lane));
  const anchor = anchorId ? items.find((i) => i.id === anchorId) : undefined;
  const endMs = anchor ? Date.parse(anchor.date) : Math.max(...visible.map((i) => Date.parse(i.date)));
  if (!Number.isFinite(endMs)) return null;
  const range = { from: isoOf(endMs - 365 * DAY), to: isoOf(endMs) };
  const ids = itemsInRange(visible, range).map((i) => i.id);
  return { range, ids, count: effectiveCount(items, ids) };
}

export function imageIdOf(items: TimelineItem[], id: string): string | undefined {
  const it = items.find((i) => i.id === id);
  if (!it) return undefined;
  if (it.viewable) return it.id;
  return it.linkedIds.find((l) => items.find((i) => i.id === l)?.viewable);
}

export const useAppStore = create<AppState>()((set, get) => {
  const clearFocus = () => {
    if (get().focus) set({ focus: null });
  };

  const patchMessage = (scope: 'list' | 'patient', id: number, fn: (m: ChatMessage) => ChatMessage) =>
    set((s) => ({ messages: { ...s.messages, [scope]: s.messages[scope].map((m) => (m.id === id ? fn(m) : m)) } }));

  return {
    screen: 'list',
    patientId: null,
    patients: [],
    timeline: null,
    selectedItemId: null,
    selectedItemIds: [],
    explicitSelection: false,
    panes: { imageItemIds: [], textItemId: null },
    lanes: ALL_LANES,
    focus: null,
    focusBusy: false,
    filter: null,
    messages: { list: [], patient: [] },
    chatBusy: false,
    epoch: 0,
    loadError: null,
    timeRange: null,
    rangeAuto: false,
    nudge: 0,
    llmMeta: null,
    llmProvider: null,
    llmOnPrem: false,
    budgetMessage: null,

    setLlmInfo: (provider, onPrem) => set({ llmProvider: provider, llmOnPrem: onPrem }),
    refreshLlmMeta: async () => {
      const pid = get().patientId;
      if (!pid) { set({ llmMeta: null }); return; }
      try {
        const m = await api.llmStatus(pid);
        if (get().patientId === pid) set({ llmMeta: m });
      } catch { /* the badge keeps its old value */ }
    },

    applyUiAction: (action) => {
      switch (action.type) {
        case 'open_list':
          set((s) => ({ screen: 'list', timeRange: null, loadError: null, epoch: s.epoch + 1, timeline: null, patientId: null, focus: null, chatBusy: false }));
          return;
        case 'open_patient': {
          const epoch = get().epoch + 1;
          set({
            screen: 'patient', patientId: action.patientId, epoch, timeline: null, selectedItemId: null, selectedItemIds: [], explicitSelection: false,
            panes: { imageItemIds: [], textItemId: null }, lanes: ALL_LANES, focus: null, chatBusy: false, loadError: null,
            timeRange: null, rangeAuto: false, llmMeta: null, budgetMessage: null,
            messages: { ...get().messages, patient: [] },
          });
          void api.llmStatus(action.patientId).then((m) => {
            if (get().epoch === epoch && !get().llmMeta) set({ llmMeta: m });
          }).catch(() => { /* the badge just stays hidden */ });
          void api.getTimeline(action.patientId).then((tl) => {
            if (get().epoch !== epoch) return;
            set({ timeline: tl });
            // Open on the period where most of the record is; "All" still shows far-off outliers (decision A).
            const main = mainCluster(tl.items);
            if (main) set({ timeRange: main, rangeAuto: true });
            // Show the latest imaging study right away (F-60).
            const latest = [...tl.items].reverse().find((i) => i.viewable && i.lane === 'imaging');
            if (latest) get().applyUiAction({ type: 'open_study', itemId: latest.id });
            else {
              // No imaging (e.g. Synthea): show the latest visit note in the text pane (F-60).
              const note = [...tl.items].reverse().find((i) => i.lane === 'encounter') ?? [...tl.items].reverse().find((i) => i.lane === 'report' || i.lane === 'pathology');
              if (note) get().applyUiAction({ type: 'open_study', itemId: note.id });
            }
            void get().sendChat('', 'summary');
          }).catch((e: unknown) => {
            if (get().epoch === epoch) set({ loadError: api.errorText(e) });
          });
          return;
        }
        case 'open_study': {
          const tl = get().timeline;
          if (!tl) return;
          const img = imageIdOf(tl.items, action.itemId);
          const rep = reportIdOf(tl.items, action.itemId);
          clearFocus();
          const lane = tl.items.find((i) => i.id === action.itemId)?.lane;
          const isClinical = lane !== undefined && CLINICAL_LANES.includes(lane);
          const cur = get().panes.imageItemIds;
          // A plain click always ends a compare: keep one image (the newer one if no new image comes).
          const keep = cur.length ? [cur[cur.length - 1]!] : [];
          set({
            selectedItemId: action.itemId,
            selectedItemIds: [action.itemId],
            explicitSelection: false,
            panes: {
              // Clinical items change the right pane only; an item without an image keeps the current one.
              imageItemIds: isClinical || !img ? keep : [img],
              textItemId: rep ?? null,
            },
          });
          return;
        }
        case 'compare': {
          const tl = get().timeline;
          if (!tl) return;
          const [a, b] = [...action.itemIds].map((id) => imageIdOf(tl.items, id) ?? id).sort((x, y) => (tl.items.find((i) => i.id === x)?.date ?? '').localeCompare(tl.items.find((i) => i.id === y)?.date ?? '')) as [string, string];
          clearFocus();
          set({ selectedItemId: b, selectedItemIds: [b], explicitSelection: false, panes: { imageItemIds: [a, b], textItemId: reportIdOf(tl.items, b) ?? null } });
          return;
        }
        case 'end_compare': {
          const { panes } = get();
          if (panes.imageItemIds.length < 2) return;
          set({ panes: { ...panes, imageItemIds: [panes.imageItemIds[1]!] } });
          return;
        }
        case 'set_time_range':
          set({ rangeAuto: false, timeRange: action.from && action.to ? { from: action.from, to: action.to } : null });
          return;
        case 'set_timeline_lanes':
          set({ lanes: action.lanes });
          return;
        case 'filter_list':
          set({ filter: { patientIds: action.patientIds, queries: action.queries, reasons: action.reasons } });
          return;
        case 'clear_filter':
          set({ filter: null });
          return;
        case 'show_focus': {
          // The result is a card in the chat column; the timeline dims everything else.
          const card: ChatMessage = { id: msgSeq++, role: 'assistant', text: '', tools: [], errors: [], cached: false, done: true, selection: null, focus: action.result };
          set((st) => ({ focus: action.result, messages: { ...st.messages, patient: [...st.messages.patient, card] } }));
          return;
        }
      }
    },

    toggleMulti: (itemId) => {
      const { selectedItemIds, selectedItemId } = get();
      const base = selectedItemIds.length ? selectedItemIds : selectedItemId ? [selectedItemId] : [];
      const next = base.includes(itemId) ? base.filter((x) => x !== itemId) : [...base, itemId];
      set({ selectedItemIds: next, explicitSelection: true, selectedItemId: next.includes(itemId) ? itemId : (next[next.length - 1] ?? null) });
    },

    selectItems: (ids, shift) => {
      if (ids.length === 0) return;
      const { selectedItemIds, selectedItemId } = get();
      let next: string[];
      if (!shift) next = ids;
      else {
        const base = selectedItemIds.length ? selectedItemIds : selectedItemId ? [selectedItemId] : [];
        next = ids.every((id) => base.includes(id)) ? base.filter((id) => !ids.includes(id)) : [...new Set([...base, ...ids])];
      }
      set({ selectedItemIds: next, explicitSelection: true, selectedItemId: next.length ? next[next.length - 1]! : null });
    },

    clearMulti: () => {
      const { selectedItemId } = get();
      set({ selectedItemIds: selectedItemId ? [selectedItemId] : [], explicitSelection: false });
    },

    loadPatients: async () => {
      if (get().patients.length > 0) return;
      try {
        set({ patients: await api.listPatients(), loadError: null });
      } catch (e) {
        set({ loadError: api.errorText(e) });
      }
    },

    sendChat: async (text, kindIn = 'message') => {
      const s = get();
      if (s.chatBusy && kindIn !== 'summary') return;
      const kind = kindIn === 'message' && s.screen === 'patient' && /summariz|まとめて/i.test(text) ? 'summarize' : kindIn;
      if (kind === 'summarize' && kindIn === 'message') {
        // Typed requests: "last 12 months" has its own path; anything over the limit is explained here instead of failing at the server.
        if (/\b(last|past)\s+(12\s+months|year)\b/i.test(text)) { await get().summarizeLast12Months(); return; }
        const t = summarizeTarget(s.timeline?.items ?? [], s.lanes, s.selectedItemIds, s.panes, s.rangeAuto ? null : s.timeRange, s.explicitSelection);
        if (t.count > MAX_SUMMARIZE) {
          const info: ChatMessage[] = [
            { id: msgSeq++, role: 'user', text, tools: [], errors: [], cached: false, done: true, selection: null, focus: null },
            { id: msgSeq++, role: 'assistant', text: `That is ${t.count} items, which is too many to summarize quickly. Narrow the period or the lanes, or ask me to summarize the last 12 months.`, tools: [], errors: [], cached: false, done: true, selection: null, focus: null },
          ];
          set((st) => ({ messages: { ...st.messages, [s.screen]: [...st.messages[s.screen], ...info] } }));
          return;
        }
      }
      const scope = s.screen;
      const epoch = s.epoch;
      const aId = msgSeq++;
      // Only the last 12 turns that have text (focus cards and empty bodies are left out): the server rejects long histories.
      const history = s.messages[scope].filter((m) => m.done && m.text.trim() !== '').slice(-12).map((m) => ({ role: m.role, text: m.text }));
      const added: ChatMessage[] = [];
      if (kind !== 'summary') added.push({ id: msgSeq++, role: 'user', text: kindIn === 'summarize' ? 'Summarize' : text, tools: [], errors: [], cached: false, done: true, selection: null, focus: null });
      added.push({ id: aId, role: 'assistant', text: '', tools: [], errors: [], cached: false, done: false, selection: null, focus: null });
      set((st) => ({ chatBusy: true, messages: { ...st.messages, [scope]: [...st.messages[scope], ...added] } }));

      const req: ChatRequest = {
        screen: scope, patientId: s.patientId, kind, message: text, history,
        view: { selectedItemId: s.selectedItemId, selectedItemIds: s.selectedItemIds, panes: s.panes, lanes: s.lanes, timeRange: s.timeRange },
        ...(kind === 'summarize' ? (() => { const t = summarizeTarget(s.timeline?.items ?? [], s.lanes, s.selectedItemIds, s.panes, s.rangeAuto ? null : s.timeRange, s.explicitSelection); return { summarizeItemIds: t.ids, anchorItemId: t.anchorId }; })() : {}),
      };
      const onEvent = (e: ChatEvent) => {
        switch (e.type) {
          case 'tool':
            patchMessage(scope, aId, (m) => ({ ...m, tools: [...m.tools, e.summary.startsWith(`${e.name}(`) ? e.summary : `${e.name}(${e.summary})`] }));
            break;
          case 'text':
            patchMessage(scope, aId, (m) => ({ ...m, text: m.text + e.delta }));
            break;
          case 'selection_summary':
            patchMessage(scope, aId, (m) => ({ ...m, selection: e.result }));
            break;
          case 'ui':
            if (get().epoch === epoch) get().applyUiAction(e.action);
            break;
          case 'error':
            patchMessage(scope, aId, (m) => ({ ...m, errors: [...m.errors, e.message] }));
            if (e.message.startsWith('AI budget') && get().epoch === epoch) set({ budgetMessage: e.message });
            break;
          case 'meta':
            patchMessage(scope, aId, (m) => ({ ...m, cached: e.meta.cached }));
            if (get().epoch === epoch) set({ llmMeta: e.meta });
            break;
          case 'done':
            patchMessage(scope, aId, (m) => ({ ...m, done: true }));
            break;
        }
      };
      // Replayed answers (recorded / cached) are revealed little by little; live ones pass straight through.
      const pacer = createPacer({ emit: onEvent, kind: kind === 'summary' || kind === 'summarize' ? kind : 'message', recorded: api.RECORDED, stale: () => get().epoch !== epoch });
      try {
        await api.chat(req, pacer.push);
      } catch (err) {
        pacer.flush();
        if (err instanceof api.BudgetError && get().epoch === epoch) set({ budgetMessage: err.message });
        onEvent({ type: 'error', message: err instanceof api.BudgetError ? err.message : api.errorText(err) });
        onEvent({ type: 'done' });
      }
      await pacer.finish();
      if (get().epoch === epoch) set({ chatBusy: false });
    },

    sendSearch: async (textIn) => {
      const s = get();
      const text = textIn.trim().slice(0, 500);
      if (!text || s.chatBusy) return;
      const epoch = s.epoch;
      const aId = msgSeq++;
      const blank = { tools: [], errors: [], cached: false, selection: null, focus: null };
      set((st) => ({
        chatBusy: true,
        messages: {
          ...st.messages,
          list: [...st.messages.list,
            { id: msgSeq++, role: 'user', text, done: true, ...blank },
            { id: aId, role: 'assistant', text: '', done: false, ...blank }],
        },
      }));
      const onEvent = (e: ChatEvent) => {
        if (e.type === 'text') patchMessage('list', aId, (m) => ({ ...m, text: m.text + e.delta }));
        else if (e.type === 'error') patchMessage('list', aId, (m) => ({ ...m, errors: [...m.errors, e.message] }));
        else if (e.type === 'meta') patchMessage('list', aId, (m) => ({ ...m, cached: e.meta.cached }));
        else if (e.type === 'done') patchMessage('list', aId, (m) => ({ ...m, done: true }));
      };
      const pacer = createPacer({ emit: onEvent, kind: 'message', recorded: api.RECORDED, stale: () => get().epoch !== epoch });
      try {
        const r = await api.search({ message: text });
        if (r === null) {
          pacer.push({ type: 'text', delta: NOT_RECORDED_TEXT });
        } else {
          // A search that finishes after the user left the list (opened a patient, came back) must not filter the list.
          if (get().epoch === epoch) set({
            filter: { patientIds: r.matches.map((m) => m.patientId), queries: r.queries, reasons: Object.fromEntries(r.matches.map((m) => [m.patientId, m.reason])) },
          });
          // The model names patients by id; show their names instead.
          const named = get().patients.reduce((t, p) => t.split(p.id).join(p.name), r.answer);
          pacer.push({ type: 'text', delta: named });
          pacer.push({ type: 'meta', meta: r.meta });
          if (!api.RECORDED && get().epoch === epoch) set({ llmMeta: r.meta });
        }
        pacer.push({ type: 'done' });
      } catch (err) {
        pacer.flush();
        onEvent({ type: 'error', message: api.errorText(err) });
        onEvent({ type: 'done' });
      }
      await pacer.finish();
      if (get().epoch === epoch) set({ chatBusy: false });
    },

    summarize: () => get().sendChat('Summarize', 'summarize'),

    nudgeRange: () => set((st) => ({ nudge: st.nudge + 1 })),

    summarizeLast12Months: async () => {
      const s = get();
      const items = s.timeline?.items ?? [];
      const cur = summarizeTarget(items, s.lanes, s.selectedItemIds, s.panes, s.rangeAuto ? null : s.timeRange, s.explicitSelection);
      const r = last12Months(items, s.lanes, cur.anchorId);
      if (!r || r.ids.length === 0) return false;
      get().applyUiAction({ type: 'set_time_range', from: r.range.from, to: r.range.to });
      // A big multi-selection would win over the range, so fall back to the one open item.
      if (s.explicitSelection || s.selectedItemIds.length >= 2) set({ selectedItemIds: s.selectedItemId ? [s.selectedItemId] : [], explicitSelection: false });
      if (r.count > MAX_SUMMARIZE) return false;
      await get().summarize();
      return true;
    },

    toggleFocus: async () => {
      const s = get();
      if (s.focus) { clearFocus(); return; }
      if (!s.patientId || s.focusBusy) return;
      const epoch = s.epoch;
      let target;
      if (s.panes.imageItemIds.length === 2) {
        target = { kind: 'compare' as const, itemIds: s.panes.imageItemIds as [string, string] };
      } else if (s.selectedItemId) {
        target = { kind: 'item' as const, itemId: s.selectedItemId };
      } else return;
      set({ focusBusy: true });
      try {
        const { result, meta } = await api.focus(s.patientId, target);
        if (get().epoch === epoch) {
          set({ llmMeta: meta });
          get().applyUiAction({ type: 'show_focus', result });
          if (meta.cached) set((st) => ({ messages: { ...st.messages, patient: st.messages.patient.map((m) => (m.focus === result ? { ...m, cached: true } : m)) } }));
        }
      } catch (e) {
        if (get().epoch === epoch) {
          if (e instanceof api.BudgetError) set({ budgetMessage: e.message });
          else set({ loadError: api.errorText(e) });
        }
      } finally {
        set({ focusBusy: false });
      }
    },
  };
});

/** True when AI calls are refused for the current patient (limit reached). */
export function aiBlocked(s: Pick<AppState, 'llmMeta' | 'budgetMessage'>): boolean {
  const m = s.llmMeta;
  return s.budgetMessage !== null || (m !== null && !m.cached && (m.patientSpentUsd >= m.patientLimitUsd || m.totalSpentUsd >= m.totalLimitUsd));
}

/** Items to ring on the timeline for the current view (selected + linked, or focus targets + related). */
export function highlightedIds(state: Pick<AppState, 'timeline' | 'focus' | 'selectedItemId' | 'selectedItemIds' | 'panes'>): Set<string> {
  const out = new Set<string>();
  const items = state.timeline?.items ?? [];
  const add = (id: string) => {
    out.add(id);
    items.find((i) => i.id === id)?.linkedIds.forEach((l) => out.add(l));
  };
  if (state.focus) {
    state.focus.targetIds.forEach(add);
    state.focus.related.forEach((r) => add(r.itemId));
  } else if (state.panes.imageItemIds.length === 2) {
    state.panes.imageItemIds.forEach(add);
  } else if (state.selectedItemIds.length > 1) {
    state.selectedItemIds.forEach((id) => out.add(id));
  } else if (state.selectedItemId) {
    add(state.selectedItemId);
  }
  return out;
}
