import { useDemoStore } from '@/demo/useDemoStore';

/** The fake cursor of the Auto demo: an arrow that glides, a ripple on each click, a "Shift" badge. Never takes pointer events. */
export function DemoCursor() {
  const c = useDemoStore((s) => s.cursor);
  const glide = useDemoStore((s) => s.glideMs);
  if (!c.visible && c.clicks === 0) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed left-0 top-0 z-[9999]" style={{ visibility: c.visible ? 'visible' : 'hidden' }}>
      <div
        className="absolute left-0 top-0"
        style={{ transform: `translate(${c.x}px, ${c.y}px)`, transition: glide ? `transform ${glide}ms cubic-bezier(0.45, 0, 0.2, 1)` : 'none' }}
      >
        <span key={c.clicks} className={c.clicks > 0 ? 'demo-ripple' : 'hidden'} />
        <svg width="26" height="26" viewBox="0 0 24 24" className="absolute left-0 top-0 drop-shadow-md" style={{ marginLeft: -2, marginTop: -2 }}>
          <path d="M3 2 L3 19 L7.6 14.8 L10.6 21.5 L13.4 20.2 L10.5 13.6 L16.8 13.4 Z" fill="#0f172a" stroke="#ffffff" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
        {c.shift && (
          <span className="absolute left-5 top-5 rounded-md border border-slate-700 bg-white px-1.5 py-0.5 text-xs font-bold text-slate-900 shadow-md">Shift</span>
        )}
      </div>
    </div>
  );
}
