import { create } from 'zustand';

export type DemoStatus = 'idle' | 'running' | 'done';

interface DemoState {
  status: DemoStatus;
  caption: string;
  cursor: { x: number; y: number; visible: boolean; shift: boolean; clicks: number };
  /** ms the cursor takes to glide to its next place (0 with prefers-reduced-motion). */
  glideMs: number;
}

/** State of the Auto demo (header button, caption, fake cursor). Module scope, read with selectors. */
export const useDemoStore = create<DemoState>(() => ({
  status: 'idle',
  caption: '',
  cursor: { x: 0, y: 0, visible: false, shift: false, clicks: 0 },
  glideMs: 800,
}));
