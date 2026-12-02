// The only place components get data from.
// Real mode (default): fetches /api/... (proxied to the local FastAPI server, see vite.config.ts).
// Mock mode (VITE_DATA_MODE=mock, or the old VITE_USE_MOCK=1): everything comes from src/mock/.
// Recorded mode (VITE_DATA_MODE=recorded): static files under ./demo-data/ replay recorded AI answers (src/api/recorded.ts).
// chat() streams NDJSON from POST /api/chat; focus() and llmStatus() are plain JSON.
import type { ChatEvent, ChatRequest, FocusResponse, FocusTarget, LlmMeta, LlmSettings, LlmSettingsUpdate, LlmTestResult, PatientSummary, PublicConfig, PatientTimeline, Report, Rule, RuleProposal, RuleTest, RulesResponse, SearchRequest, SearchResponse, Series } from '@/types/api';
import { readNdjson } from '@/lib/ndjson';
import * as rec from '@/api/recorded';
import { mockChat } from '@/mock/chat';
import { mockFocus } from '@/mock/focus';
import { mockSearch } from '@/mock/search';
import { MOCK_PROPOSAL, MOCK_RULES } from '@/mock/rules';
import { mockSliceUrl } from '@/mock/images';
import { ALL_PATIENTS, getMockPatient } from '@/mock/patients';

const MODE: string = (import.meta.env.VITE_DATA_MODE as string | undefined) || (import.meta.env.VITE_USE_MOCK === '1' ? 'mock' : 'real');
export const USE_MOCK = MODE === 'mock';
/** Public demo: no server, no live AI. */
export const RECORDED = MODE === 'recorded';

export const SERVER_DOWN = "Can't reach the local server";

const delay = (min = 200, max = 600) => new Promise<void>((r) => setTimeout(r, min + Math.random() * (max - min)));

export class ApiError extends Error {
  readonly status: number;
  /** A message written by the server for the user (e.g. "Too many items…"), shown as is. */
  readonly detail: string | null;
  constructor(message: string, status: number, detail: string | null = null) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

/** Message to show the user for a failed call. */
export function errorText(e: unknown): string {
  if (!(e instanceof ApiError) || e.status === 0) return SERVER_DOWN;
  console.warn(`API error ${e.status}: ${e.message}`); // the status code stays in the console only
  if (e.detail) return e.detail;
  if (e.status >= 500) return 'The local server had a problem. Try again in a moment.';
  return 'The request was rejected by the local server. Try a smaller selection or a different question.';
}

async function getJson<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path);
  } catch {
    throw new ApiError(SERVER_DOWN, 0);
  }
  // The Vite proxy answers 500/502/504 when the target is down.
  if (!res.ok) throw new ApiError(`${res.status} ${path}`, res.status);
  return (await res.json()) as T;
}

const enc = encodeURIComponent;

// GET /api/patients
export async function listPatients(): Promise<PatientSummary[]> {
  if (RECORDED) return rec.listPatients();
  if (USE_MOCK) { await delay(); return ALL_PATIENTS; }
  return getJson<PatientSummary[]>('/api/patients');
}

// GET /api/patients/{id}/timeline
export async function getTimeline(patientId: string): Promise<PatientTimeline> {
  if (RECORDED) return rec.getTimeline(patientId);
  if (USE_MOCK) { await delay(); return getMockPatient(patientId).timeline; }
  return getJson<PatientTimeline>(`/api/patients/${enc(patientId)}/timeline`);
}

const reportCache = new Map<string, Report>();

// GET /api/text/{resourceType}/{id}  (itemId = 'DiagnosticReport/<id>' or 'DocumentReference/<id>')
export async function getReport(itemId: string): Promise<Report> {
  if (RECORDED) return rec.getReport(itemId);
  if (USE_MOCK) {
    await delay(150, 400);
    const pid = itemId.split('/')[1]?.split('-')[0] ?? '';
    const r = getMockPatient(pid.startsWith('synthea') ? `synthea-${itemId.split('-')[1]}` : pid).reports[itemId];
    if (!r) throw new Error(`Report not found: ${itemId}`);
    return r;
  }
  const hit = reportCache.get(itemId);
  if (hit) return hit;
  const slash = itemId.indexOf('/');
  if (slash < 0) throw new ApiError(`Bad item id: ${itemId}`, 400);
  const r = await getJson<Report>(`/api/text/${enc(itemId.slice(0, slash))}/${enc(itemId.slice(slash + 1))}`);
  reportCache.set(itemId, r);
  return r;
}

// GET /api/studies/{uid}/series
export async function listSeries(studyUid: string): Promise<Series[]> {
  if (RECORDED) return rec.listSeries(studyUid);
  if (USE_MOCK) {
    await delay(150, 400);
    const pid = studyUid.split('.')[3] ?? '';
    return getMockPatient(pid).series[studyUid] ?? [];
  }
  return getJson<Series[]>(`/api/studies/${enc(studyUid)}/series`);
}

// GET /api/images/{studyUid}/{seriesUid}/{index}  (index starts at 0). Returns a URL string.
export function imageUrl(studyUid: string, seriesUid: string, index: number): string {
  if (RECORDED) return rec.imageUrl(studyUid, seriesUid, index);
  if (USE_MOCK) {
    const pid = studyUid.split('.')[3] ?? '';
    const s = getMockPatient(pid).series[studyUid]?.find((x) => x.seriesUid === seriesUid);
    return mockSliceUrl(seriesUid, s?.description ?? 'Series', s?.modality ?? '', index, s?.instanceCount ?? 1);
  }
  return `/api/images/${enc(studyUid)}/${enc(seriesUid)}/${index}`;
}

// ---------- chat / focus / llm status ----------

/** The server refused because the spend limit was reached (HTTP 429). The message comes from the server. */
export class BudgetError extends ApiError {
  constructor(message: string) {
    super(message, 429);
  }
}

const MOCK_META: LlmMeta = {
  model: 'mock', modelLabel: 'Mock (no AI)', costUsd: 0, cached: false,
  patientSpentUsd: 0, patientLimitUsd: 3, totalSpentUsd: 0, totalLimitUsd: 60,
};

async function throwIfBad(res: Response, path: string): Promise<void> {
  if (res.ok) return;
  let detail: string | null = null;
  if (res.status === 429 || res.status === 503 || (res.status >= 400 && res.status < 500)) {
    let msg: string | null = null;
    try {
      const b = (await res.json()) as { message?: unknown; detail?: unknown };
      const d = b.detail as { message?: unknown } | string | undefined;
      if (typeof b.message === 'string') msg = b.message;
      else if (typeof d === 'string') msg = d;
      else if (d && typeof d.message === 'string') msg = d.message;
    } catch { /* no readable body */ }
    // A 429 is a budget refusal only when the server says so ("AI budget…"); an overload (429/503) is a normal, retryable error.
    if (res.status === 429 && msg !== null && msg.startsWith('AI budget')) throw new BudgetError(msg);
    // Only a message the server wrote for people is shown; FastAPI's own validation lists are not.
    if (msg && /^[A-Z][^{}[\]]{8,300}$/.test(msg)) detail = msg;
  }
  throw new ApiError(`${res.status} ${path}`, res.status, detail);
}

async function postJson(path: string, body: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new ApiError(SERVER_DOWN, 0);
  }
  await throwIfBad(res, path);
  return res;
}

const isChatEvent = (v: unknown): v is ChatEvent =>
  typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string';

// POST /api/chat  (NDJSON: one ChatEvent per line, delivered in order as they arrive)
export async function chat(req: ChatRequest, onEvent: (e: ChatEvent) => void): Promise<void> {
  if (RECORDED) return rec.chat(req, onEvent);
  if (USE_MOCK) {
    await delay(150, 300);
    const data = req.screen === 'list'
      ? { isMock: true, patients: ALL_PATIENTS, timeline: { items: [] }, reports: {} }
      : { isMock: true, patients: ALL_PATIENTS, ...getMockPatient(req.patientId ?? 'siimandy') };
    await mockChat(req, (e) => {
      if (e.type === 'done') onEvent({ type: 'meta', meta: MOCK_META });
      onEvent(e);
    }, data);
    return;
  }
  const res = await postJson('/api/chat', req);
  if (!res.body) throw new ApiError('No response body', res.status);
  try {
    await readNdjson(res.body, (v) => { if (isChatEvent(v)) onEvent(v); });
  } catch {
    throw new ApiError(SERVER_DOWN, 0); // the connection dropped mid-stream
  }
}

// POST /api/search  -> SearchResponse. Recorded mode: null when the question was not recorded.
export async function search(req: SearchRequest): Promise<SearchResponse | null> {
  if (RECORDED) return rec.search(req);
  if (USE_MOCK) { await delay(400, 700); return mockSearch(req); }
  const res = await postJson('/api/search', req);
  return (await res.json()) as SearchResponse;
}

// POST /api/focus  -> { result, meta }
export async function focus(patientId: string, target: FocusTarget): Promise<FocusResponse> {
  if (RECORDED) return rec.focus(patientId, target);
  if (USE_MOCK) {
    await delay(400, 600);
    const data = { isMock: true, patients: ALL_PATIENTS, ...getMockPatient(patientId) };
    return { result: mockFocus(patientId, target, data), meta: MOCK_META };
  }
  const res = await postJson('/api/focus', { patientId, target });
  return (await res.json()) as FocusResponse;
}

// GET /api/llm/status?patientId=
export async function llmStatus(patientId: string): Promise<LlmMeta> {
  if (RECORDED) return rec.llmStatus(patientId);
  if (USE_MOCK) return MOCK_META;
  return getJson<LlmMeta>(`/api/llm/status?patientId=${enc(patientId)}`);
}

// GET /api/public-config (real mode)
export async function getPublicConfig(): Promise<PublicConfig> {
  return getJson<PublicConfig>('/api/public-config');
}

// ---------- LLM settings (real mode only; the Settings entry is hidden in mock/recorded) ----------

/** Settings can be changed only against the real local server. */
export const SETTINGS_AVAILABLE = !USE_MOCK && !RECORDED;

async function sendJson<T>(method: 'PUT' | 'POST', path: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new ApiError(SERVER_DOWN, 0);
  }
  await throwIfBad(res, path);
  return (await res.json()) as T;
}

// GET /api/settings
export async function getSettings(): Promise<LlmSettings> {
  return getJson<LlmSettings>('/api/settings');
}

// PUT /api/settings  -> the saved settings (the server switches at once)
export async function saveSettings(update: LlmSettingsUpdate): Promise<LlmSettings> {
  return sendJson<LlmSettings>('PUT', '/api/settings', update);
}

// POST /api/settings/test  -> one short call to check the connection
export async function testSettings(update: LlmSettingsUpdate): Promise<LlmTestResult> {
  return sendJson<LlmTestResult>('POST', '/api/settings/test', update);
}

// ---------- reading rules (records/contracts/rules.md §3) ----------

async function rulesJson<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(SERVER_DOWN, 0);
  }
  await throwIfBad(res, path);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

/** Message for a failed rules call (budget, rate limit, a sentence that cannot be a rule, a read-only server). */
export function rulesErrorText(e: unknown): string {
  if (e instanceof BudgetError) return e.message;
  if (e instanceof ApiError) {
    if (e.detail) return e.detail;
    if (e.status === 429) return 'Too many requests right now. Try again in a moment.';
    if (e.status === 404) return 'Saving is disabled in this demo.';
    if (e.status === 422) return 'That could not be turned into a rule. Try describing the drug, lab or biopsy and the time window.';
  }
  return errorText(e);
}

// Mock mode keeps its own copy in memory so the switches, save and delete can be tried.
let mockRules: Rule[] = MOCK_RULES.map((r) => ({ ...r }));

// GET /api/rules
export async function getRules(): Promise<RulesResponse> {
  if (RECORDED) return rec.getRules();
  if (USE_MOCK) { await delay(100, 250); return { rules: mockRules.map((r) => ({ ...r })), canEdit: true }; }
  return rulesJson<RulesResponse>('GET', '/api/rules');
}

// POST /api/rules/test  (not used by the screen yet; the proposal carries its own test)
export async function testRule(rule: Rule): Promise<RuleTest> {
  if (RECORDED) throw new ApiError('404 /api/rules/test', 404);
  if (USE_MOCK) return MOCK_PROPOSAL.test;
  return rulesJson<RuleTest>('POST', '/api/rules/test', { rule });
}

// POST /api/rules/propose. Recorded mode: null when the sentence was not recorded.
export async function proposeRule(message: string): Promise<RuleProposal | null> {
  if (RECORDED) return rec.proposeRule(message);
  if (USE_MOCK) { await delay(700, 1200); return MOCK_PROPOSAL; }
  return rulesJson<RuleProposal>('POST', '/api/rules/propose', { message });
}

// POST /api/rules  -> the saved rule
export async function saveRule(rule: Rule): Promise<Rule> {
  if (RECORDED) throw new ApiError('404 /api/rules', 404);
  if (USE_MOCK) { await delay(100, 250); mockRules = [...mockRules.filter((r) => r.id !== rule.id), rule]; return rule; }
  return rulesJson<Rule>('POST', '/api/rules', { rule });
}

// PATCH /api/rules/{id}
export async function setRuleEnabled(id: string, enabled: boolean): Promise<Rule> {
  if (RECORDED) throw new ApiError('404 /api/rules', 404);
  if (USE_MOCK) {
    await delay(80, 200);
    mockRules = mockRules.map((r) => (r.id === id ? { ...r, enabled } : r));
    return mockRules.find((r) => r.id === id)!;
  }
  return rulesJson<Rule>('PATCH', `/api/rules/${enc(id)}`, { enabled });
}

// DELETE /api/rules/{id}  (rules added by users only)
export async function deleteRule(id: string): Promise<void> {
  if (RECORDED) throw new ApiError('404 /api/rules', 404);
  if (USE_MOCK) { await delay(80, 200); mockRules = mockRules.filter((r) => r.id !== id); return; }
  await rulesJson<void>('DELETE', `/api/rules/${enc(id)}`);
}
