import { create } from 'zustand';
import * as api from '@/api/client';
import type { PublicConfig } from '@/types/api';

interface PublicState {
  /** null until /api/public-config has answered (or failed). */
  config: PublicConfig | null;
  loaded: boolean;
  load: () => Promise<void>;
}

/** Public-mode facts from the server (real mode only). Module-scoped store; read with selectors. */
export const usePublicConfig = create<PublicState>()((set, get) => ({
  config: null,
  loaded: false,
  load: async () => {
    if (get().loaded) return;
    if (api.USE_MOCK || api.RECORDED) { set({ loaded: true }); return; }
    try {
      set({ config: await api.getPublicConfig(), loaded: true });
    } catch {
      set({ config: null, loaded: true }); // an older server without the endpoint: treat as not public
    }
  },
}));

/** "Dec 4, 6:00 PM CT" for an ISO instant, in Chicago time. */
export function formatLiveUntil(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const s = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);
  return `${s} CT`;
}
