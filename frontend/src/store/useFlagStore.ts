import { create } from 'zustand';

interface FlagState {
  /** Item id whose "Check before reading" window is open (null = closed). */
  openFor: string | null;
  /** Scans whose window already opened by itself in this patient session. */
  seen: Record<string, true>;
  show: (itemId: string) => void;
  close: () => void;
  markSeen: (itemId: string) => void;
  resetSession: () => void;
}

/** State of the reading-flags window. Module scope, read with selectors. */
export const useFlagStore = create<FlagState>((set) => ({
  openFor: null,
  seen: {},
  show: (itemId) => set({ openFor: itemId }),
  close: () => set({ openFor: null }),
  markSeen: (itemId) => set((s) => ({ seen: { ...s.seen, [itemId]: true } })),
  resetSession: () => set({ openFor: null, seen: {} }),
}));
