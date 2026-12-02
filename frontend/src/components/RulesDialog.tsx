import { useEffect, useId, useState } from 'react';
import { ListChecks, Loader2, Trash2 } from 'lucide-react';
import * as api from '@/api/client';
import { NOT_RECORDED_TEXT } from '@/api/recorded';
import { ModalShell } from '@/components/ModalShell';
import { LOOK_FOR_WORD, readable, timingText } from '@/lib/ruleText';
import { cn } from '@/lib/utils';
import { useRulesStore } from '@/store/useRulesStore';
import type { Rule, RuleProposal } from '@/types/api';

export const RULE_EXAMPLES = [
  'Before a contrast CT, flag creatinine above 1.5 mg/dL in the last 30 days',
  'Flag a PET within 6 weeks after a biopsy',
] as const;

/** Header button + the window. Always shown, in every mode. */
export function RulesButton() {
  const openWindow = useRulesStore((s) => s.openWindow);
  const open = useRulesStore((s) => s.open);
  return (
    <>
      <button
        type="button"
        data-demo="rules-button"
        aria-haspopup="dialog"
        onClick={openWindow}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-400 bg-white px-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"
      >
        <ListChecks size={16} aria-hidden /> Rules
      </button>
      {open && <RulesDialog />}
    </>
  );
}

/** What a rule says, in plain words (also used by the proposal card). */
function RuleFacts({ rule }: { rule: Rule }) {
  const names = rule.names.length ? `${rule.names.slice(0, 8).join(', ')}${rule.names.length > 8 ? `, … (${rule.names.length})` : ''}` : null;
  return (
    <>
      <div className="text-base font-bold leading-snug text-slate-900">{readable(rule.title, rule)}</div>
      <div className="mt-0.5 text-sm font-semibold text-slate-700">
        {rule.appliesTo.join(', ')} · {LOOK_FOR_WORD[rule.lookFor]} · {timingText(rule)}
      </div>
      {names && <div className="text-sm text-slate-600">Looks for: {names}</div>}
      {rule.excludeWords && rule.excludeWords.length > 0 && <div className="text-sm text-slate-600">Excludes: {rule.excludeWords.join(', ')}</div>}
      <div className="mt-0.5 text-sm leading-snug text-slate-700"><span className="font-semibold text-slate-900">Why: </span>{readable(rule.why, rule)}</div>
      {rule.source && <div className="text-sm text-slate-600">Source: {rule.source}</div>}
    </>
  );
}

function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className={cn('relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50', on ? 'border-emerald-700 bg-emerald-600' : 'border-slate-400 bg-slate-300')}
    >
      <span className={cn('inline-block size-4 rounded-full bg-white shadow transition-transform', on ? 'translate-x-6' : 'translate-x-1')} />
    </button>
  );
}

function RuleRow({ rule, canEdit }: { rule: Rule; canEdit: boolean }) {
  const changed = useRulesStore((s) => s.changed);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await f(); await changed(); } catch (e) { setErr(api.rulesErrorText(e)); } finally { setBusy(false); }
  };
  return (
    <li data-demo="rule-row" className={cn('flex gap-3 py-2.5', !rule.enabled && 'opacity-60')}>
      <div className="min-w-0 flex-1"><RuleFacts rule={rule} />{err && <div role="alert" className="mt-1 text-sm font-semibold text-red-700">{err}</div>}</div>
      <div className="flex shrink-0 flex-col items-end gap-1.5">
        <span className={cn('rounded-full border px-2 py-0.5 text-xs font-semibold', rule.builtin ? 'border-slate-500 text-slate-700' : 'border-violet-700 text-violet-700')}>
          {rule.builtin ? 'Built-in' : 'Added in chat'}
        </span>
        {canEdit && (
          <>
            <Switch on={rule.enabled} label={`${rule.enabled ? 'Turn off' : 'Turn on'}: ${readable(rule.title, rule)}`} disabled={busy} onChange={() => void run(() => api.setRuleEnabled(rule.id, !rule.enabled))} />
            {!rule.builtin && (
              <button type="button" disabled={busy} onClick={() => void run(() => api.deleteRule(rule.id))} className="inline-flex h-7 items-center gap-1 rounded-md border border-red-700 px-2 text-sm font-semibold text-red-800 hover:bg-red-50 disabled:opacity-50">
                <Trash2 size={14} aria-hidden /> Delete
              </button>
            )}
          </>
        )}
      </div>
    </li>
  );
}

function ProposalCard({ p, canEdit, onDiscard, onSaved }: { p: RuleProposal; canEdit: boolean; onDiscard: () => void; onSaved: () => void }) {
  const changed = useRulesStore((s) => s.changed);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const t = p.test;
  const patients = t.patientsHit ?? new Set(t.hits.map((h) => h.patientId)).size;
  const save = async () => {
    setBusy(true); setErr(null);
    try { await api.saveRule(p.rule); await changed(); onSaved(); } catch (e) { setErr(api.rulesErrorText(e)); } finally { setBusy(false); }
  };
  return (
    <div data-demo="rule-proposal" className="mt-3 rounded-lg border-2 border-violet-600 bg-violet-50/40 p-3">
      <div className="text-xs font-semibold uppercase tracking-wide text-violet-800">Proposed rule · not saved yet</div>
      <div className="mt-1"><RuleFacts rule={p.rule} /></div>
      <p className="mt-1.5 text-sm italic leading-snug text-slate-700">{p.note}</p>
      <div className="mt-2 rounded-md border border-slate-300 bg-white p-2">
        <div className="text-sm font-bold text-slate-900">
          {t.hitCount === 0
            ? `Would not flag any scan (${t.scansChecked} scans checked in ${t.patientsChecked} patients)`
            : `Would flag ${t.hitCount}${t.truncated ? '+' : ''} scan${t.hitCount === 1 ? '' : 's'} in ${patients}${t.truncated ? '+' : ''} of ${t.patientsChecked} patients`}
        </div>
        {t.hits.length > 0 && (
          <ul className="mt-1 max-h-28 divide-y divide-slate-100 overflow-y-auto text-sm">
            {t.hits.map((h) => (
              <li key={`${h.itemId}`} className="flex flex-wrap items-baseline gap-x-2 py-0.5">
                <span className="font-semibold">{h.patientName}</span>
                <span className="text-slate-600">{h.scanLabel}</span>
                <span className="min-w-0 text-slate-800">{h.title}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {err && <div role="alert" className="mt-2 text-sm font-semibold text-red-700">{err}</div>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {canEdit ? (
          <button type="button" data-demo="rule-save" disabled={busy} onClick={() => void save()} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-700 px-3 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60">
            {busy && <Loader2 size={14} className="animate-spin" aria-hidden />} Save rule
          </button>
        ) : (
          <span className="text-sm font-semibold text-slate-700">Saving is disabled in this demo</span>
        )}
        <button type="button" onClick={onDiscard} className="inline-flex h-9 items-center rounded-lg border border-slate-400 bg-white px-3 text-sm font-semibold hover:bg-slate-50">Discard</button>
      </div>
    </div>
  );
}

function AddRule({ canEdit }: { canEdit: boolean }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<RuleProposal | null>(null);
  const propose = async (message: string) => {
    const m = message.trim();
    if (!m || busy) return;
    setBusy(true); setError(null); setProposal(null);
    try {
      const p = await api.proposeRule(m);
      if (p) setProposal(p); else setError(NOT_RECORDED_TEXT);
    } catch (e) {
      setError(api.rulesErrorText(e));
    } finally { setBusy(false); }
  };
  return (
    <section aria-label="Add a rule in plain language" className="border-b border-slate-200 py-3">
      <h3 className="text-base font-bold text-slate-900">Add a rule in plain language</h3>
      <form className="mt-1.5 flex gap-2" onSubmit={(e) => { e.preventDefault(); void propose(text); }}>
        <input
          value={text}
          onChange={(e) => setText(e.target.value.slice(0, 500))}
          placeholder="e.g. Flag a PET within 6 weeks after a biopsy"
          aria-label="Describe the rule"
          data-demo="rule-input"
          className="h-10 min-w-0 flex-1 rounded-lg border border-slate-400 bg-white px-3 text-base"
        />
        <button type="submit" disabled={busy || text.trim() === ''} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-sm font-semibold text-white disabled:opacity-50">
          {busy && <Loader2 size={14} className="animate-spin" aria-hidden />} Propose
        </button>
      </form>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {RULE_EXAMPLES.map((ex, i) => (
          <button key={ex} type="button" data-demo={`rule-example-${i}`} disabled={busy} onClick={() => { setText(ex); void propose(ex); }} className="rounded-full border border-slate-400 bg-white px-2.5 py-1 text-left text-sm hover:bg-slate-50 disabled:opacity-50">
            {ex}
          </button>
        ))}
      </div>
      {busy && <div role="status" className="mt-2 flex items-center gap-2 text-sm text-slate-700"><Loader2 size={14} className="animate-spin" aria-hidden /> Writing a rule and trying it on all patients…</div>}
      {error && <div role="alert" className="mt-2 rounded-md border border-red-300 bg-red-50 px-2 py-1.5 text-sm font-semibold text-red-800">{error}</div>}
      {proposal && <ProposalCard p={proposal} canEdit={canEdit} onDiscard={() => setProposal(null)} onSaved={() => { setProposal(null); setText(''); }} />}
    </section>
  );
}

function RulesDialog() {
  const titleId = useId();
  const close = useRulesStore((s) => s.closeWindow);
  const rules = useRulesStore((s) => s.rules);
  const canEdit = useRulesStore((s) => s.canEdit);
  const loading = useRulesStore((s) => s.loading);
  const error = useRulesStore((s) => s.error);
  const load = useRulesStore((s) => s.load);
  const [first, setFirst] = useState(true);
  useEffect(() => { if (!loading) setFirst(false); }, [loading]);
  return (
    <ModalShell
      titleId={titleId}
      onClose={close}
      closeDemo="rules-close"
      header={(
        <>
          <h2 id={titleId} data-demo="rules-dialog" className="text-lg font-bold text-slate-900">Reading rules</h2>
          <div className="text-sm text-slate-600">What the record is checked for before a scan is read. Rules run without AI.</div>
        </>
      )}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-4">
        {!canEdit && !loading && !error && <div className="mt-2 rounded-md bg-slate-100 px-2 py-1 text-sm font-semibold text-slate-700">Read-only in this demo</div>}
        <AddRule canEdit={canEdit} />
        <section aria-label="Rules" className="pb-2">
          {(loading && first) && <div role="status" className="flex items-center gap-2 py-4 text-sm text-slate-700"><Loader2 size={14} className="animate-spin" aria-hidden /> Loading rules…</div>}
          {error && (
            <div role="alert" className="my-3 rounded-md border border-red-300 bg-red-50 px-2 py-1.5 text-sm font-semibold text-red-800">
              {error} <button type="button" onClick={() => void load()} className="ml-1 underline">Try again</button>
            </div>
          )}
          {!error && !loading && rules.length === 0 && <div className="py-4 text-sm text-slate-600">No rules are listed in this recording.</div>}
          {rules.length > 0 && <ul className="divide-y divide-slate-200">{rules.map((r) => <RuleRow key={r.id} rule={r} canEdit={canEdit} />)}</ul>}
        </section>
      </div>
      <div className="shrink-0 border-t border-slate-200 px-4 py-2 text-sm text-slate-600">Rule-based reminders from the record. Not a diagnosis.</div>
    </ModalShell>
  );
}
