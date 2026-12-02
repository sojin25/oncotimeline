import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

/** Front window with a focus trap. Esc, the close button (data-demo = closeDemo) or a click outside closes it. Focus returns to where it was. */
export function ModalShell({ titleId, onClose, closeDemo, header, children, className = 'max-w-2xl', tone = 'slate' }: {
  titleId: string; onClose: () => void; closeDemo?: string; header: ReactNode; children: ReactNode; className?: string; tone?: 'slate' | 'amber';
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => { before?.isConnected && before.focus?.(); };
  }, []);

  // On the document, so Esc and Tab still work after the focused button disappeared (focus falls back to <body>).
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Tab') return;
    const f = [...(boxRef.current?.querySelectorAll<HTMLElement>('button, input, [href], [tabindex]:not([tabindex="-1"])') ?? [])]
      .filter((x) => !(x as HTMLButtonElement).disabled && x.getBoundingClientRect().width > 0);
    if (f.length === 0) return;
    const first = f[0]!, last = f[f.length - 1]!;
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    else if (!boxRef.current?.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  };

  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e);
    document.addEventListener('keydown', h, true);
    return () => document.removeEventListener('keydown', h, true);
  }, []);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`flex max-h-[88vh] w-full flex-col rounded-xl border-2 ${tone === 'amber' ? 'border-amber-500' : 'border-slate-500'} bg-white shadow-2xl ${className}`}
      >
        <div className={`flex shrink-0 items-center gap-2 rounded-t-[10px] px-4 py-2.5 ${tone === 'amber' ? 'bg-amber-100' : 'bg-slate-100'}`}>
          <div className="min-w-0 flex-1">{header}</div>
          <button
            ref={closeRef}
            type="button"
            data-demo={closeDemo}
            aria-label="Close"
            onClick={onClose}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-slate-500 bg-white text-slate-900 hover:bg-slate-50"
          >
            <X size={16} aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
