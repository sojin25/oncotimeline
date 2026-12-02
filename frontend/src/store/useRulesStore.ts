import { create } from 'zustand';
import * as api from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import type { Rule } from '@/types/api';

interface RulesState {
  open: boolean;
  rules: Rule[];
  canEdit: boolean;
  loading: boolean;
  error: string | null;
  openWindow: () => void;
  closeWindow: () => void;
  load: () => Promise<void>;
  /** After any rule change: reload the list and refetch the open patient's timeline (its flags come from the rules). */
  changed: () => Promise<void>;
}

async function refetchTimeline(): Promise<void> {
  const s = useAppStore.getState();
  if (s.screen !== 'patient' || !s.patientId) return;
  const epoch = s.epoch;
  try {
    const tl = await api.getTimeline(s.patientId);
    if (useAppStore.getState().epoch === epoch) useAppStore.setState({ timeline: tl });
  } catch { /* the old timeline stays */ }
}

/** State of the "Reading rules" window. Module scope, read with selectors. */
export const useRulesStore = create<RulesState>((set, get) => ({
  open: false,
  rules: [],
  canEdit: false,
  loading: false,
  error: null,
  openWindow: () => { set({ open: true }); void get().load(); },
  closeWindow: () => set({ open: false }),
  load: async () => {
    set({ loading: true, error: null });
    try {
      const r = await api.getRules();
      set({ rules: r.rules, canEdit: r.canEdit, loading: false });
    } catch (e) {
      set({ loading: false, error: api.rulesErrorText(e) });
    }
  },
  changed: async () => {
    await Promise.all([get().load(), refetchTimeline()]);
  },
}));
