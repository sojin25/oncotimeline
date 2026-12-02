import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Ban, ListChecks, Loader2, Send } from 'lucide-react';
import { RECORDED } from '@/api/client';
import { formatLiveUntil, usePublicConfig } from '@/store/usePublicConfig';
import { cn } from '@/lib/utils';
import { skipReveal } from '@/lib/revealPacer';
import { SEARCH_EXAMPLES } from '@/lib/searchExamples';
import { Button } from '@/components/ui/button';
import { RichText } from '@/components/CitedText';
import { FlagPanel } from '@/components/FlagPanel';
import { FocusSections } from '@/components/FocusSections';
import { SelectionSummaryView } from '@/components/SelectionSummaryView';
import { aiBlocked, last12Months, MAX_SUMMARIZE, summarizeTarget, useAppStore } from '@/store/useAppStore';

const MAX_INPUT = 4000;
const GENERIC_EXAMPLES = ['Summarize the last 12 months', 'What changed in the latest visit?', 'Show all'];
const PATIENT_EXAMPLES = [
  'How did the tumor respond between the two PET/CT scans?',
  'Compare the two PET/CT scans side by side',
  'Open the latest CT',
];

const usd = (n: number): string => `$${n.toFixed(2)}`;

export const LIVE_URL = (import.meta.env.VITE_LIVE_URL as string | undefined)?.trim() || '';

/** Public live demo: how long the AI is on (shown in real mode only when the server says it is public). */
function PublicNote() {
  const cfg = usePublicConfig((s) => s.config);
  const label = useAppStore((s) => s.llmMeta?.modelLabel);
  if (!cfg?.publicMode) return null;
  const until = cfg.liveUntil ? formatLiveUntil(cfg.liveUntil) : null;
  return (
    <div className="basis-full text-xs leading-snug text-slate-600">
      Live AI ({label?.split(' + ')[0] ?? 'Claude Sonnet 5.5'}){until ? ` until ${until}` : ''}, with a spending cap.
    </div>
  );
}

/** Always-visible model + spend line (N-17). The model name comes from the server. */
function LlmBadge({ scope }: { scope: 'list' | 'patient' }) {
  const meta = useAppStore((s) => s.llmMeta);
  const llmOnPrem = useAppStore((s) => s.llmOnPrem);
  const onPrem = meta !== null && (llmOnPrem || meta.modelLabel.includes('(on-prem)'));
  if (RECORDED && scope === 'list') return null; // the list screen has one notice of its own (PatientList)
  if (RECORDED) {
    return (
      <>
        <div className="min-w-0 basis-full rounded-md border border-slate-300 bg-slate-50 px-2 py-0.5 text-[13px] leading-tight text-slate-700">
          Recorded demo — AI answers were generated earlier by {meta?.modelLabel ?? 'Claude Sonnet 5.5'}
        </div>
        <div className="basis-full text-xs leading-snug text-slate-600">
          The full app on GitHub runs live: add your own API key (Claude, OpenAI) or a local model in Settings.
          {LIVE_URL && (
            <>
              {' '}
              <a href={LIVE_URL} target="_blank" rel="noreferrer" className="font-semibold text-blue-700 underline">Try the live version →</a>
            </>
          )}
        </div>
      </>
    );
  }
  if (!meta) return scope === 'patient' ? <div className="ml-auto text-[13px] text-slate-600">AI: checking…</div> : null;
  const patient = scope === 'patient';
  if (onPrem) {
    return (
      <div className="ml-auto min-w-0 rounded-md border border-slate-300 bg-slate-50 px-2 py-0.5 text-[13px] leading-tight text-slate-700">
        AI: {meta.modelLabel.replace(/\s*\(on-prem\)\s*$/, '')} (on-prem) · on-prem, no API cost
      </div>
    );
  }
  const spent = patient ? meta.patientSpentUsd : meta.totalSpentUsd;
  const limit = patient ? meta.patientLimitUsd : meta.totalLimitUsd;
  const warn = limit > 0 && spent / limit >= 0.8;
  return (
    <div
      className={cn(
        'ml-auto min-w-0 rounded-md border px-2 py-0.5 text-[13px] leading-tight',
        warn ? 'border-amber-600 bg-amber-100 font-semibold text-amber-900' : 'border-slate-300 bg-slate-50 text-slate-700',
      )}
    >
      AI: {meta.modelLabel} · {usd(spent)} of {usd(limit)} used {patient ? 'for this patient' : 'in total'}
    </div>
  );
}

export function Chat({ scope }: { scope: 'list' | 'patient' }) {
  const messages = useAppStore((s) => s.messages[scope]);
  const busy = useAppStore((s) => s.chatBusy);
  const blocked = useAppStore(aiBlocked) && scope === 'patient';
  const budgetMessage = useAppStore((s) => s.budgetMessage);
  const experimental = useAppStore((s) => !RECORDED && (s.llmProvider !== null ? s.llmProvider !== 'anthropic' : s.llmMeta !== null && s.llmMeta.modelLabel.includes('(on-prem)')));
  const sendChat = useAppStore((s) => s.sendChat);
  const summarize = useAppStore((s) => s.summarize);
  const timeline = useAppStore((s) => s.timeline);
  const lanes = useAppStore((s) => s.lanes);
  const selectedIds = useAppStore((s) => s.selectedItemIds);
  const panes = useAppStore((s) => s.panes);
  const timeRange = useAppStore((s) => s.timeRange);
  const rangeAuto = useAppStore((s) => s.rangeAuto);
  const explicit = useAppStore((s) => s.explicitSelection);
  const target = useMemo(() => summarizeTarget(timeline?.items ?? [], lanes, selectedIds, panes, rangeAuto ? null : timeRange, explicit), [timeline, lanes, selectedIds, panes, timeRange, rangeAuto, explicit]);
  const targetCount = target.count;
  const tooMany = targetCount > MAX_SUMMARIZE;
  const last12 = useMemo(() => (tooMany ? last12Months(timeline?.items ?? [], lanes, target.anchorId) : null), [tooMany, timeline, lanes, target.anchorId]);
  const summarize12 = useAppStore((s) => s.summarizeLast12Months);
  const nudgeRange = useAppStore((s) => s.nudgeRange);
  const [panelOpen, setPanelOpen] = useState(false);
  const [stillBig, setStillBig] = useState(false);
  const noImaging = timeline !== null && !timeline.items.some((i) => i.lane === 'imaging');
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const sendSearch = useAppStore((s) => s.sendSearch);
  const examples = scope === 'list' ? SEARCH_EXAMPLES : noImaging ? GENERIC_EXAMPLES : PATIENT_EXAMPLES;

  // Keep the START of the newest answer in view: once it is taller than the chat area, pin its top (no chasing the tail
  // while it is revealed). User messages and answers that fit still scroll to the end.
  useLayoutEffect(() => {
    const box = listRef.current;
    if (!box) return;
    const nodes = box.querySelectorAll<HTMLElement>('[data-msg]');
    const last = nodes[nodes.length - 1];
    if (last && last.dataset.msg === 'assistant' && last.offsetHeight > box.clientHeight) {
      box.scrollTop += last.getBoundingClientRect().top - box.getBoundingClientRect().top;
    } else {
      box.scrollTop = box.scrollHeight;
    }
  }, [messages]);

  const send = (text: string) => {
    const t = text.trim();
    if (!t || busy || blocked) return;
    setDraft('');
    void (scope === 'list' ? sendSearch(t) : sendChat(t));
  };

  return (
    <aside
      aria-label="Chat"
      className="flex h-full min-h-0 min-w-0 flex-col gap-2 rounded-xl border border-slate-300 bg-white p-3"
    >
      {scope === 'list' && (
        <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="text-lg font-bold" title="Search across all patients in plain language.">Chat</h2>
          <LlmBadge scope={scope} />
          <PublicNote />
        </div>
      )}
      {blocked && (
        <div role="status" className="flex shrink-0 items-start gap-2 rounded-md border border-amber-600 bg-amber-50 p-2 text-sm text-amber-900">
          <Ban size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>{budgetMessage ?? 'The AI limit for this patient has been reached.'} Summarize, AI Focus and chat are turned off for this patient.</span>
        </div>
      )}
      {scope === 'patient' && (
        <Button
          className={cn('min-h-10 w-full shrink-0 text-base', tooMany && 'border border-amber-600 bg-amber-100 text-amber-900 hover:bg-amber-200')}
          data-demo="summarize"
          disabled={busy || blocked || timeline === null}
          aria-expanded={tooMany ? panelOpen : undefined}
          title={`${target.ids.length} records; lab values counted per test`}
          onClick={() => { if (tooMany) { setPanelOpen((v) => !v); setStillBig(false); } else void summarize(); }}
        >
          <ListChecks size={20} aria-hidden />
          Summarize · {targetCount} item{targetCount === 1 ? '' : 's'}{tooMany ? ' — too many' : target.note}
        </Button>
      )}
      {scope === 'patient' && <FlagPanel />}
      {scope === 'patient' && (
        // Owner request (12/1): Summarize on top, the model/spend line under it.
        <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="text-lg font-bold" title="Ask a question, or tell the app what to show.">Chat</h2>
          <LlmBadge scope={scope} />
          <PublicNote />
        </div>
      )}
      {experimental && <div className="shrink-0 text-xs text-slate-600">Experimental: answers from non-Claude models are not validated.</div>}
      {scope === 'patient' && tooMany && panelOpen && (
        <div role="region" aria-label="Narrow the summary" className="flex shrink-0 flex-col gap-2 rounded-md border border-amber-600 bg-amber-50 p-2.5 text-sm text-amber-950">
          <div className="text-base leading-snug">That's a lot of records. Narrow it down to keep the summary fast and cheap.</div>
          {stillBig && <div className="font-semibold">Even the last 12 months is still more than {MAX_SUMMARIZE} items. Pick a shorter period or fewer lanes.</div>}
          <div className="flex flex-col gap-1.5">
            {last12 && last12.ids.length > 0 && (
              <Button
                variant="outline"
                className="min-h-9 justify-start text-sm"
                disabled={busy}
                onClick={() => { void summarize12().then((ok) => { if (ok) setPanelOpen(false); else setStillBig(true); }); }}
              >
                Last 12 months ({last12.count} items)
              </Button>
            )}
            <Button variant="outline" className="min-h-9 justify-start text-sm" onClick={() => { setPanelOpen(false); nudgeRange(); }}>
              I'll pick a period or lanes
            </Button>
          </div>
        </div>
      )}
      <div ref={listRef} className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} data-msg="user" className="max-w-[90%] self-end rounded-xl bg-blue-700 px-3 py-2.5 text-base text-white">{m.text}</div>
          ) : (
            <div key={m.id} data-msg="assistant" onClick={m.done ? undefined : skipReveal} className="max-w-[95%] self-start rounded-xl bg-slate-100 p-3 text-base leading-relaxed">
              {m.tools.length > 0 && (
                <div className="mb-1.5 font-mono text-xs text-slate-600">
                  {m.tools.join(' → ')}
                  {m.cached && !RECORDED && <span className="ml-1.5 font-sans">(cached, $0)</span>}
                </div>
              )}
              {m.focus && (
                <div className="mb-1">
                  <div className="mb-2 text-base font-bold">AI Focus{m.focus.kind === 'compare' ? ' · comparing the two studies' : ''}{m.cached && !RECORDED && <span className="ml-1.5 text-sm font-normal text-slate-600">(cached, $0)</span>}</div>
                  <FocusSections focus={m.focus} />
                </div>
              )}
              {m.text !== '' && <div><RichText text={m.text} /></div>}
              {!m.done && (
                <div className="mt-1 flex items-center gap-1.5 text-sm text-slate-600" role="status">
                  <Loader2 size={14} className="animate-spin" aria-hidden />
                  {m.tools.length > 0 ? `${m.tools[m.tools.length - 1]}…` : 'Working…'}
                </div>
              )}
              {m.errors.map((er, k) => (
                <div key={k} className="mt-1 text-sm text-red-800">{er}</div>
              ))}
              {m.selection && <SelectionSummaryView result={m.selection} />}
            </div>
          ),
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 border-t border-slate-300 pt-2">
        {examples.map((q) => (
          <button
            key={q}
            type="button"
            disabled={busy || blocked}
            onClick={() => send(q)}
            className="min-h-8 rounded-lg border border-slate-400 bg-white px-2.5 py-1 text-left text-sm leading-snug hover:bg-slate-50 disabled:opacity-50"
          >
            {q}
          </button>
        ))}
        {draft.length >= 3500 && <div className="text-right text-xs text-slate-600" aria-live="polite">{draft.length} / {MAX_INPUT}</div>}
        <form
          className="flex gap-2"
          onSubmit={(e) => { e.preventDefault(); send(draft); }}
        >
          <label htmlFor={`chat-input-${scope}`} className="sr-only">Message</label>
          <input
            id={`chat-input-${scope}`}
            data-demo="chat-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={scope === 'list' ? 'Ask about all patients…' : 'Type a message…'}
            maxLength={MAX_INPUT}
            className="h-10 min-w-0 flex-1 rounded-lg border border-slate-400 px-3 text-base"
          />
          <Button type="submit" data-demo="chat-send" disabled={busy || blocked || draft.trim() === ''} className="h-10">
            <Send size={16} aria-hidden /> Send
          </Button>
        </form>
      </div>
    </aside>
  );
}
