// Recorded demo (VITE_DATA_MODE=recorded): the same calls as the real API, answered from static files
// under ./demo-data/ (relative to the page, so it works under a GitHub Pages sub-path).
// File layout and the hash key: records/contracts/recorded-demo.md.
import type {
  ChatEvent, ChatRequest, FocusResponse, FocusResult, FocusTarget, LlmMeta, PatientSummary, PatientTimeline, Report, RuleProposal, RulesResponse, SearchRequest, SearchResponse, Series,
} from '@/types/api';

const BASE = './demo-data';
const enc = encodeURIComponent;

export const NOT_RECORDED_TEXT = 'This public demo replays answers recorded earlier. Run the app locally for live AI.';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function getStatic<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}/${path}`);
  if (!res.ok) throw new Error(`${res.status} ${path}`);
  return (await res.json()) as T;
}

/** Like getStatic but a missing file (or a server that answers a missing file with an HTML page) gives null. */
async function getStaticOrNull<T>(path: string): Promise<T | null> {
  try {
    return await getStatic<T>(path);
  } catch {
    return null;
  }
}

// ---------- key (same rule as the exporter) ----------

/** Canonical JSON: sorted keys, no spaces, non-ASCII escaped as \uXXXX (like Python's json.dumps). */
export function canonicalJson(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') {
    return JSON.stringify(v).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  }
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${canonicalJson(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

/** First 16 hex digits of sha256. Needs a secure context (https or localhost); returns null otherwise. */
export async function shortHash(text: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

export function chatKeyMaterial(req: ChatRequest): string {
  return canonicalJson({
    patientId: req.patientId,
    kind: req.kind,
    message: (req.message ?? '').trim().toLowerCase(),
    targets: [...(req.summarizeItemIds ?? [])].sort(),
    anchor: req.anchorItemId ?? null,
  });
}

export function focusKeyMaterial(patientId: string, target: FocusTarget): string {
  const t = target.kind === 'compare' ? { ...target, itemIds: [...target.itemIds].sort() } : target;
  return canonicalJson({ patientId, target: t });
}

// ---------- plain data ----------

export const listPatients = (): Promise<PatientSummary[]> => getStatic<PatientSummary[]>('patients.json');

export const getTimeline = (patientId: string): Promise<PatientTimeline> => getStatic<PatientTimeline>(`timeline/${enc(patientId)}.json`);

/** itemId = 'DiagnosticReport/<id>' or 'DocumentReference/<id>' -> text/<ResourceType>__<id>.json */
export function getReport(itemId: string): Promise<Report> {
  const slash = itemId.indexOf('/');
  if (slash < 0) return Promise.reject(new Error(`Bad item id: ${itemId}`));
  return getStatic<Report>(`text/${enc(itemId.slice(0, slash))}__${enc(itemId.slice(slash + 1))}.json`);
}

export const listSeries = (studyUid: string): Promise<Series[]> => getStatic<Series[]>(`series/${enc(studyUid)}.json`);

/** Only the exported slices exist (indexes 0..instanceCount-1 from the series file). */
export const imageUrl = (studyUid: string, seriesUid: string, index: number): string =>
  `${BASE}/images/${enc(studyUid)}/${enc(seriesUid)}/${index}.jpg`;

const FALLBACK_META: LlmMeta = {
  model: 'claude-sonnet-5-5', modelLabel: 'Claude Sonnet 5.5', costUsd: 0, cached: true,
  patientSpentUsd: 0, patientLimitUsd: 0, totalSpentUsd: 0, totalLimitUsd: 0,
};
const metaCache = new Map<string, LlmMeta>();

/** Status of the recording for a patient. Spend numbers are always 0: nothing is computed here. */
export async function llmStatus(patientId: string): Promise<LlmMeta> {
  const hit = metaCache.get(patientId);
  if (hit) return hit;
  const m = await getStaticOrNull<LlmMeta>(`llm/status/${enc(patientId)}.json`);
  const meta: LlmMeta = { ...(m ?? FALLBACK_META), costUsd: 0, cached: true, patientSpentUsd: 0, totalSpentUsd: 0 };
  metaCache.set(patientId, meta);
  return meta;
}

// ---------- chat / focus replay ----------

/** Cut a text delta into small pieces so the replay looks like streaming. */
function pieces(s: string, n = 18): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n));
  return out;
}

export async function chat(req: ChatRequest, onEvent: (e: ChatEvent) => void): Promise<void> {
  const meta = req.patientId ? await llmStatus(req.patientId) : FALLBACK_META;
  const hash = await shortHash(chatKeyMaterial(req));
  const events = hash ? await getStaticOrNull<ChatEvent[]>(`llm/chat/${hash}.json`) : null;
  await sleep(250);
  if (!Array.isArray(events) || events.length === 0) {
    onEvent({ type: 'text', delta: NOT_RECORDED_TEXT });
    onEvent({ type: 'meta', meta });
    onEvent({ type: 'done' });
    return;
  }
  let sentMeta = false;
  for (const e of events) {
    if (e.type === 'meta') { // the recorded spend is not shown; the badge reads the recording status instead
      if (!sentMeta) { onEvent({ type: 'meta', meta }); sentMeta = true; }
      continue;
    }
    if (e.type === 'done' && !sentMeta) { onEvent({ type: 'meta', meta }); sentMeta = true; }
    if (e.type === 'text') {
      for (const p of pieces(e.delta)) { onEvent({ type: 'text', delta: p }); await sleep(14); }
    } else {
      onEvent(e);
      await sleep(e.type === 'tool' ? 350 : 40);
    }
  }
}

function notRecordedFocus(target: FocusTarget): FocusResult {
  return {
    kind: target.kind,
    targetIds: target.kind === 'item' ? [target.itemId] : target.kind === 'compare' ? [...target.itemIds] : [],
    what: NOT_RECORDED_TEXT,
    related: [],
    sections: [],
  };
}

export async function focus(patientId: string, target: FocusTarget): Promise<FocusResponse> {
  const meta = await llmStatus(patientId);
  const hash = await shortHash(focusKeyMaterial(patientId, target));
  const rec = hash ? await getStaticOrNull<FocusResponse>(`llm/focus/${hash}.json`) : null;
  await sleep(400);
  if (!rec || !rec.result) return { result: notRecordedFocus(target), meta };
  return { result: rec.result, meta };
}

/** Search key: first 16 hex digits of sha256 of the trimmed, lower-cased message (backend: demokey.search_key). */
export const searchKeyMaterial = (req: SearchRequest): string => req.message.trim().toLowerCase();

/** The recorded answer to a search, or null when that question was not recorded. */
export async function search(req: SearchRequest): Promise<SearchResponse | null> {
  const hash = await shortHash(searchKeyMaterial(req));
  const rec = hash ? await getStaticOrNull<SearchResponse>(`llm/search/${hash}.json`) : null;
  await sleep(500);
  if (!rec || typeof rec.answer !== 'string' || !Array.isArray(rec.matches)) return null;
  return { ...rec, queries: rec.queries ?? [], meta: { ...FALLBACK_META, cached: true } };
}

// ---------- rules ----------

/** The rules list (read-only). An older recording without rules.json gives an empty list. */
export async function getRules(): Promise<RulesResponse> {
  const r = await getStaticOrNull<RulesResponse>('rules.json');
  return { rules: Array.isArray(r?.rules) ? r.rules : [], canEdit: false };
}

/** Rule-proposal key: same as search (sha256 of the trimmed, lower-cased sentence). Null when that sentence was not recorded. */
export async function proposeRule(message: string): Promise<RuleProposal | null> {
  const hash = await shortHash(message.trim().toLowerCase());
  const r = hash ? await getStaticOrNull<RuleProposal>(`llm/rules/${hash}.json`) : null;
  await sleep(700);
  if (!r || !r.rule || !r.test) return null;
  return { ...r, meta: { ...FALLBACK_META, cached: true } };
}
