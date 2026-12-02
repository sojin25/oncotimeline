import { Play, RotateCcw, Square } from 'lucide-react';
import { startAutoDemo, stopAutoDemo } from '@/demo/autoDemo';
import { useDemoStore } from '@/demo/useDemoStore';

/** Header button: starts the Auto demo; while it runs it is "Stop demo"; afterwards "Replay demo". */
export function AutoDemoButton() {
  const status = useDemoStore((s) => s.status);
  const running = status === 'running';
  const Icon = running ? Square : status === 'done' ? RotateCcw : Play;
  return (
    <button
      type="button"
      data-demo-control
      onClick={() => (running ? stopAutoDemo() : void startAutoDemo())}
      title={running ? 'Stop the demo (Esc)' : 'Watch a short guided tour that runs by itself'}
      className={
        running
          ? 'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border-2 border-red-700 bg-red-700 px-2.5 text-sm font-semibold text-white hover:bg-red-800'
          : 'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border-2 border-blue-700 bg-blue-700 px-2.5 text-sm font-semibold text-white hover:bg-blue-800'
      }
    >
      <Icon size={16} aria-hidden /> {running ? 'Stop demo' : status === 'done' ? 'Replay demo' : 'Auto demo'}
    </button>
  );
}

/** Caption of the current step. It lives in the header so it never covers the screen. */
export function DemoCaption() {
  const caption = useDemoStore((s) => s.caption);
  if (!caption) return null;
  return (
    <div role="status" className="min-w-0 flex-1 truncate rounded-full bg-slate-900 px-3 py-1 text-center text-sm font-semibold text-white">
      {caption}
    </div>
  );
}
