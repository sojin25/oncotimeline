import { useEffect, useId, useState } from 'react';
import { Loader2, Settings, X } from 'lucide-react';
import { errorText, getSettings, saveSettings, testSettings } from '@/api/client';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/store/useAppStore';
import type { LlmProvider, LlmSettings, LlmSettingsUpdate, LlmTestResult } from '@/types/api';

const PROVIDERS: { id: LlmProvider; label: string }[] = [
  { id: 'anthropic', label: 'Claude (Anthropic)' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'openai_compatible', label: 'Local server (OpenAI-compatible: Ollama, vLLM, LM Studio)' },
];

const SOURCE_TEXT: Record<LlmSettings['source'], string> = { settings: 'from Settings', env: 'from .env', default: 'default' };

const keyOf = (s: LlmSettings, p: LlmProvider): string | null =>
  p === 'anthropic' ? s.keys.anthropic : p === 'openai' ? s.keys.openai : s.keys.compatible;

const inputCls = 'h-10 w-full min-w-0 rounded-lg border border-slate-400 bg-white px-3 text-base';

/** Settings button in the header + the dialog (F-90–F-93). Keys are only typed here, never kept in the browser. */
export function SettingsButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-400 bg-white px-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"
      >
        <Settings size={16} aria-hidden /> Settings
      </button>
      {open && <SettingsDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function SettingsDialog({ onClose }: { onClose: () => void }) {
  const setLlmInfo = useAppStore((s) => s.setLlmInfo);
  const refreshLlmMeta = useAppStore((s) => s.refreshLlmMeta);
  const uid = useId();
  const [saved, setSaved] = useState<LlmSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [provider, setProvider] = useState<LlmProvider>('anthropic');
  const [mainModel, setMainModel] = useState('');
  const [noteModel, setNoteModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [removeKey, setRemoveKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<LlmTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getSettings().then((s) => {
      if (!live) return;
      setSaved(s);
      setProvider(s.provider);
      setMainModel(s.mainModel);
      setNoteModel(s.noteModel);
      setBaseUrl(s.baseUrl ?? '');
    }).catch((e: unknown) => { if (live) setLoadError(errorText(e)); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pickProvider = (p: LlmProvider) => {
    if (!saved || p === provider) return;
    setProvider(p);
    setApiKey('');
    setRemoveKey(false);
    setResult(null);
    setError(null);
    if (p === saved.provider) {
      setMainModel(saved.mainModel);
      setNoteModel(saved.noteModel);
      setBaseUrl(saved.baseUrl ?? '');
    } else {
      const sug = saved.suggestedModels[p] ?? [];
      setMainModel(sug[0] ?? '');
      setNoteModel(sug[1] ?? sug[0] ?? '');
      if (p !== 'openai_compatible') setBaseUrl('');
    }
  };

  const local = provider === 'openai_compatible';
  const ready = saved !== null && mainModel.trim() !== '' && noteModel.trim() !== '' && (!local || baseUrl.trim() !== '');
  const busy = testing || saving;
  const currentKey = saved ? keyOf(saved, provider) : null;

  const build = (): LlmSettingsUpdate => {
    const u: LlmSettingsUpdate = { provider, mainModel: mainModel.trim(), noteModel: noteModel.trim() };
    if (local) u.baseUrl = baseUrl.trim();
    if (removeKey) u.apiKey = '';
    else if (apiKey !== '') u.apiKey = apiKey;
    return u;
  };

  const test = async () => {
    setTesting(true);
    setResult(null);
    setError(null);
    try {
      setResult(await testSettings(build()));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const s = await saveSettings(build());
      setLlmInfo(s.provider, s.onPrem);
      setApiKey(''); // the typed key never stays in the page
      await refreshLlmMeta();
      onClose();
    } catch (e) {
      setApiKey('');
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const models = saved?.suggestedModels[provider] ?? [];
  // A real list (a datalist only shows entries matching what is already typed, so the other models were hidden).
  const OTHER = '__other__';
  const field = (id: string, label: string, hint: string, value: string, set: (v: string) => void) => {
    const listed = models.includes(value);
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={`${uid}-${id}`} className="text-sm font-semibold">{label} <span className="font-normal text-slate-600">· {hint}</span></label>
        <select
          id={`${uid}-${id}`}
          value={listed ? value : OTHER}
          onChange={(e) => { set(e.target.value === OTHER ? '' : e.target.value); setResult(null); }}
          className={inputCls}
        >
          {models.map((m) => <option key={m} value={m}>{m}</option>)}
          <option value={OTHER}>Other… (type a model name)</option>
        </select>
        {!listed && (
          <input
            aria-label={`${label} name`}
            value={value}
            onChange={(e) => { set(e.target.value); setResult(null); }}
            placeholder="Model name"
            className={inputCls}
            autoComplete="off"
            spellCheck={false}
          />
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Settings" className="flex max-h-full w-full max-w-xl flex-col gap-3 overflow-y-auto rounded-xl border border-slate-400 bg-white p-4 shadow-xl">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-bold">Settings · AI model</h2>
          {saved && <span className="rounded-md border border-slate-300 bg-slate-50 px-1.5 text-xs text-slate-700">{SOURCE_TEXT[saved.source]}</span>}
          <button type="button" aria-label="Close" onClick={onClose} className="ml-auto rounded-md p-1 hover:bg-slate-100"><X size={18} aria-hidden /></button>
        </div>
        {loadError && <div role="alert" className="text-sm font-semibold text-red-800">{loadError}</div>}
        {!saved && !loadError && <div className="flex items-center gap-2 text-sm text-slate-600"><Loader2 size={14} className="animate-spin" aria-hidden /> Loading…</div>}
        {saved && (
          <>
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-sm font-semibold">Provider</legend>
              {PROVIDERS.map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-base">
                  <input type="radio" name={`${uid}-provider`} checked={provider === p.id} onChange={() => pickProvider(p.id)} className="size-4" />
                  {p.label}
                </label>
              ))}
            </fieldset>
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              {field('main', 'Main model', 'Summaries and questions', mainModel, setMainModel)}
              {field('note', 'Note model', 'Structuring clinic notes', noteModel, setNoteModel)}
            </div>
            {local && (
              <div className="flex flex-col gap-1">
                <label htmlFor={`${uid}-url`} className="text-sm font-semibold">Base URL</label>
                <input id={`${uid}-url`} value={baseUrl} onChange={(e) => { setBaseUrl(e.target.value); setResult(null); }} placeholder="http://localhost:11434/v1" className={inputCls} autoComplete="off" spellCheck={false} />
              </div>
            )}
            <div className="flex flex-col gap-1">
              <label htmlFor={`${uid}-key`} className="text-sm font-semibold">API key{local && <span className="font-normal text-slate-600"> · optional</span>}</label>
              <input
                id={`${uid}-key`}
                type="password"
                value={apiKey}
                onChange={(e) => { setApiKey(e.target.value); setRemoveKey(false); setResult(null); }}
                placeholder={removeKey ? 'Will be removed on Save' : currentKey ?? 'Not set'}
                className={inputCls}
                autoComplete="off"
                spellCheck={false}
              />
              <div className="flex items-center gap-3 text-sm text-slate-700">
                <span>Current key: {removeKey ? 'Not set (removed on Save)' : currentKey ?? 'Not set'}</span>
                {currentKey !== null && !removeKey && (
                  <button type="button" className="font-semibold text-blue-800 underline" onClick={() => { setRemoveKey(true); setApiKey(''); setResult(null); }}>Remove key</button>
                )}
                {removeKey && <button type="button" className="font-semibold text-blue-800 underline" onClick={() => setRemoveKey(false)}>Undo</button>}
              </div>
            </div>
            <p className="text-sm text-slate-700">
              Keys are stored only on this computer (data/settings.json) and are never shown in full.
              {local && ' On-prem: no API cost. Answers from non-Claude models are experimental.'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" className="min-h-10" disabled={!ready || busy} onClick={() => void test()}>
                {testing && <Loader2 size={16} className="animate-spin" aria-hidden />} Test connection
              </Button>
              <Button className="min-h-10" disabled={!ready || busy} onClick={() => void save()}>
                {saving && <Loader2 size={16} className="animate-spin" aria-hidden />} Save
              </Button>
              <Button variant="outline" className="min-h-10" disabled={saving} onClick={onClose}>Cancel</Button>
            </div>
            <div aria-live="polite" className="min-h-5 text-sm">
              {result && (
                <span className={cn('font-semibold', result.ok ? 'text-green-800' : 'text-red-800')}>
                  {result.ok ? 'Connected' : 'Failed'}: {result.message}{result.latencyMs !== null ? ` (${result.latencyMs} ms)` : ''}
                </span>
              )}
              {error && <span className="font-semibold text-red-800">{error}</span>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
