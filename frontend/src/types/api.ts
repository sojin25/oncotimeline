export type Lane = 'imaging' | 'report' | 'pathology' | 'diagnosis' | 'encounter' | 'lab' | 'medication';
// encounter = 受診（診療記録の本文は getReport で読む）、lab = 血液データ 1 件、medication = 処方 1 件（期間は date〜endDate）

export interface PatientSummary {
  id: string;                 // 'siimandy'
  name: string;               // 'Andy'
  source: 'siim' | 'synthea';
  hasImages: boolean;
  mainDiagnosis: string | null;   // null → 'Not recorded'
  imageKinds: string[];       // ['CT', 'PET/CT', 'Bone scan']
  reportCount: number;
  studyCount: number;
  gender: string | null;
  birthDate: string | null;
  hasClinical: boolean;       // 受診・血液データ・処方のどれかがあるか
}

export interface TimelineItem {
  id: string;                 // 'ImagingStudy/abc'
  lane: Lane;
  date: string;
  label: string;              // 印に書く短い文字。'PET/CT'、'Biopsy'、'Lung cancer'
  title: string;              // 'FDG PET/CT (post-treatment)'
  n: number | null;           // レポートの番号（report と pathology の段の DiagnosticReport に通しで。1 から、時間順）
  studyUid: string | null;    // 画像を出せる項目だけ
  modality: string | null;    // 'CT' 'PT' 'NM' 'SM' ...
  viewable: boolean;          // 画像として出せるか
  hasReportText: boolean;     // 本文が空でないか（F-17）
  linkedIds: string[];        // 同じ出来事の別の項目（検査 ↔ レポート）
  endDate: string | null;     // medication の期間の終わり（続いていれば null）。他の段は null
  value: number | null;       // lab の値。他の段は null
  unit: string | null;        // lab の単位（'ng/mL'）
  refHigh: number | null;     // lab の基準値の上限（無ければ null）。超えたら強調する
  synthetic: boolean;         // 手元で足した合成のカルテなら true（画面に印を出す）
}

/** 規則の id（records/contracts/rules.md）。`chemo-before-pet` など */
export type ReadingFlagKind = string;

/** 読影の前の注意（FDG の集積を紛らわせる要因）。規則で出す（AI なし）。records/contracts/reading-flags.md */
export interface ReadingFlag {
  id: string;                 // 'ImagingStudy/a956…:chemo'
  itemId: string;             // 注意の対象の検査（PET を含む imaging の項目）
  kind: ReadingFlagKind;
  title: string;              // 1 行の英語。事実だけ
  detail: string;             // 1〜2 文の英語。控えめな言い方
  days: number;               // 原因の出来事から撮影までの日数（0 以上）
  sourceIds: string[];        // 根拠のタイムラインの項目の ID（1 件以上）
}

export interface PatientTimeline {
  patient: PatientSummary;
  items: TimelineItem[];      // 時間順
  flags: ReadingFlag[];       // 無ければ []。古い記録済みデータには無いので、読むときは ?? [] にする
}

export interface Report {
  id: string;                 // 'DiagnosticReport/xyz'
  title: string;
  date: string;
  text: string;               // 空なら ''
  isEmpty: boolean;
}

export interface Series {
  seriesUid: string;
  modality: string;
  description: string;
  instanceCount: number;
  viewable: boolean;
}

// 下の枠は役割固定（要件 v0.6 F-18）: 左下 = 画像（1 つ、比較なら 2 つ）、右下 = 本文（レポート・診療記録・血液データ・処方）
export interface PaneState {
  imageItemIds: string[];       // 0〜2 個。2 個 = 比較（古い順）
  textItemId: string | null;    // 右下に出す項目
}

export type UiAction =
  | { type: 'open_patient'; patientId: string }
  | { type: 'open_list' }
  | { type: 'open_study'; itemId: string }                       // 選んで、左に画像、右にレポート
  | { type: 'compare'; itemIds: [string, string] }               // 左下に 2 つ並べ、右下は新しい方の本文
  | { type: 'end_compare' }
  | { type: 'set_timeline_lanes'; lanes: Lane[] }
  | { type: 'set_time_range'; from: string | null; to: string | null }   // F-14。null,null = 全期間（All）
  | { type: 'filter_list'; patientIds: string[]; queries: string[]; reasons: Record<string, string> }
  | { type: 'clear_filter' }
  | { type: 'show_focus'; result: FocusResult };                 // 結果は右の区画（チャット）に出す

export interface FocusPoint { text: string; citeIds: string[] }
export interface FocusResult {
  kind: 'item' | 'compare' | 'range';
  targetIds: string[];                       // item: 1 つ、compare: 2 つ、range: 期間内の全部
  what: string;                              // これは何のデータか（1 行）
  related: { itemId: string; why: string }[];   // compare では空でよい
  sections: { heading: string; points: FocusPoint[] }[];
  // item: [{heading:'What to look for'}]
  // compare: [{heading:'Same'},{heading:'Changed'},{heading:'Now'}]
}

// 以前の記載と、それを上書きした新しい記載（records/contracts/chat.md 追加 2026-12-01）
export interface SupersededRow {
  was: string;                // 以前の記載（1 文）
  wasCiteIds: string[];       // 1 件以上
  now: string;                // 上書きした新しい記載（1 文）
  nowCiteIds: string[];       // 1 件以上、was より後の日付
}

// 複数選択のまとめ（F-81〜83）
export interface SelectionSummary {
  itemIds: string[];                          // まとめた項目
  anchorItemId: string | null;                // 基準の検査（開いている検査、または対象の中で最新の画像検査）
  course: FocusPoint[];                       // 1. Course so far（時間順、各文に citeIds）
  lookAt: FocusPoint[];                       // 2. What to look at now（基準の検査を読むときに確かめるとよい所、各点に citeIds）
  superseded: SupersededRow[];                // 3. Superseded by later records（無ければ []。古い控えには無いので ?? [] で読む）
  rows: { itemId: string; date: string; kind: string; keyFacts: string[] }[];  // Details（折りたたみの表）
  suggestions: FocusPoint[];                  // 提案。色を分けた枠と注意書き（空でもよい）
  clinicalHistory: string;                    // Copy as clinical history 用の英文 2〜3 文（根拠の番号は含めない）
}

// AI の使用状況（N-15〜17）
export interface LlmMeta {
  model: string;              // 'claude-sonnet-5-5'
  modelLabel: string;         // 'Claude Sonnet 5.5'
  costUsd: number;            // この 1 回の額（控えから返したら 0）
  cached: boolean;            // 控えから返したか
  patientSpentUsd: number;    // この患者で使った合計
  patientLimitUsd: number;    // 5
  totalSpentUsd: number;
  totalLimitUsd: number;
}

// POST /api/focus の応答
export interface FocusResponse { result: FocusResult; meta: LlmMeta }

export type FocusTarget =
  | { kind: 'item'; itemId: string }
  | { kind: 'compare'; itemIds: [string, string] }
  | { kind: 'range'; from: string; to: string };

// POST /api/chat が少しずつ返すもの（1 行 1 件）
export type ChatEvent =
  | { type: 'tool'; name: string; summary: string }     // 'get_reports(andy)'
  | { type: 'text'; delta: string }                     // [[id]] を含む
  | { type: 'ui'; action: UiAction }
  | { type: 'selection_summary'; result: SelectionSummary }   // F-81〜83。text の代わりに、またはあとに 1 回送る
  | { type: 'error'; message: string }
  | { type: 'meta'; meta: LlmMeta }                     // done の直前に 1 回（N-17）
  | { type: 'done' };

export interface ChatRequest {
  screen: 'list' | 'patient';
  patientId: string | null;
  kind: 'message' | 'summary' | 'summarize';   // summary = 患者を開いたときの最初の要約、summarize = Summarize ボタン（F-81）
  message: string;
  history: { role: 'user' | 'assistant'; text: string }[];
  view: { selectedItemId: string | null; selectedItemIds: string[]; panes: PaneState; lanes: Lane[]; timeRange: { from: string; to: string } | null };
  // timeRange = 時間軸で表示している範囲（全期間なら null）。summarize で選択が無いときは、この範囲の項目が対象（F-74）
  // summarize の対象 = selectedItemIds ∪ panes の項目。空なら lanes に出ている項目全部（画面側で itemIds に入れて送る）
  summarizeItemIds?: string[];
  anchorItemId?: string | null;   // summarize の基準の検査（画面が決める。F-81）
  // selectedItemIds = Shift で複数選んだ項目（F-80）。1 つだけ選んだときは [selectedItemId]
}

// ---- LLM settings (F-90–F-93, records/contracts/providers.md) ----
export type LlmProvider = 'anthropic' | 'openai' | 'openai_compatible';

// GET /api/public-config（公開モードかどうか。秘密は含まない）
export interface PublicConfig { publicMode: boolean; liveUntil: string | null; totalLimitUsd: number }

export interface LlmSettings {
  provider: LlmProvider;
  mainModel: string;              // まとめる役
  noteModel: string;              // 診療記録を構造化する役
  baseUrl: string | null;         // openai_compatible のときの URL（例 http://localhost:11434/v1）
  onPrem: boolean;                // 費用を数えない（openai_compatible）
  keys: { anthropic: string | null; openai: string | null; compatible: string | null };  // 伏せた形（'sk-…abcd'）か null
  source: 'settings' | 'env' | 'default';   // どこから読んだか
  suggestedModels: Record<LlmProvider, string[]>;
}

export interface LlmSettingsUpdate {
  provider: LlmProvider;
  mainModel: string;
  noteModel: string;
  baseUrl?: string | null;
  apiKey?: string | null;         // 選んだプロバイダーのキー。undefined = 変えない、'' か null = 消す
}

export interface LlmTestResult { ok: boolean; message: string; latencyMs: number | null }

// ---- Cross-patient search (F-40–F-43, records/contracts/search.md) ----
// POST /api/search (JSON, not a stream)
export interface SearchRequest { message: string }   // 1–500 characters

export interface SearchMatch {
  patientId: string;          // same as PatientSummary.id
  reason: string;             // one line, e.g. 'Lung cancer NOS · PET/CT 2000-04-19'
}

export interface SearchResponse {
  answer: string;             // 1–2 English sentences (also the count for "how many" questions)
  queries: string[];          // FHIR searches that were run, without the base URL
  matches: SearchMatch[];     // empty = no match
  total: number;              // matches.length
  meta: LlmMeta;
}

// ---------- 規則（records/contracts/rules.md §1）----------

export type RuleAppliesTo = 'PET' | 'CT' | 'MRI' | 'Mammogram' | 'Bone scan' | 'Any';
export type RuleLookFor = 'medication' | 'lab' | 'pathology' | 'encounter';
export type RuleTiming = 'ended_before' | 'started_before' | 'around';

export interface RuleThreshold {
  op: '>=' | '>' | '<=' | '<';
  value: number;
  unit: string;
}

export interface Rule {
  id: string;                 // 'chemo-before-pet'
  enabled: boolean;
  builtin: boolean;           // 既定の規則は消せない（切ることはできる）
  appliesTo: RuleAppliesTo[]; // 1 件以上
  lookFor: RuleLookFor;
  names: string[];            // 小文字。語の頭に当てる。pathology では空でもよい
  timing: RuleTiming;
  windowDays: number;         // 0〜3650
  threshold: RuleThreshold | null;   // lab のときだけ
  title: string;              // 差し込み: {days} {date} {names} {value} {unit}
  why: string;
  titleOngoing?: string;      // 期間が撮影日をまたぐときの題（サーバーが付ける場合）
  whyOngoing?: string;
  excludeWords?: string[];    // この語を含む項目は当てない
  source: string;             // 空でもよい
  createdBy: string;          // 'builtin' | 'chat' | ...
  createdAt: string;          // YYYY-MM-DD
}

export interface RuleTestHit {
  patientId: string;
  patientName: string;
  itemId: string;
  scanLabel: string;          // 'PET/CT 2000-04-19'
  title: string;
  days: number;
  sourceIds: string[];
}

// POST /api/rules/test の応答（hits は 50 件まで）
export interface RuleTest {
  patientsChecked: number;
  scansChecked: number;
  hits: RuleTestHit[];
  hitCount: number;
  truncated: boolean;
  patientsHit?: number;       // サーバーが付ける。あれば「M of P patients」の M に使う
}

// POST /api/rules/propose の応答（保存はしない）
export interface RuleProposal {
  rule: Rule;
  test: RuleTest;
  note: string;               // この規則が何をするか、モデルが置いた仮定
  meta: LlmMeta;
}

// GET /api/rules の応答
export interface RulesResponse {
  rules: Rule[];
  canEdit: boolean;           // 公開モードでなく、手元からの依頼のとき true
}
