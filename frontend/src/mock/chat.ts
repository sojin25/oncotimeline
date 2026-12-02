import type { ChatEvent, ChatRequest, FocusPoint, PatientSummary, SelectionSummary, SupersededRow, TimelineItem } from '@/types/api';

/** What the mock answers from: the patient's timeline and the report texts that were loaded. */
export interface MockDataLike {
  isMock: boolean;                                   // true = hand-written demo data (ids like 'DiagnosticReport/siimandy-ct1')
  patients: PatientSummary[];
  timeline: { items: TimelineItem[] };
  reports: Record<string, { text: string }>;
}

type Emit = (e: ChatEvent) => void;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function stream(text: string, emit: Emit) {
  // Split on spaces but keep [[...]] markers whole.
  const parts = text.match(/\s*\[\[[^\]]+\]\]|\s*\S+/g) ?? [];
  for (const p of parts) {
    emit({ type: 'text', delta: p });
    await sleep(25);
  }
}

async function tool(emit: Emit, name: string, summary: string) {
  emit({ type: 'tool', name, summary });
  await sleep(350);
}

function firstSentence(t: string): string {
  const flat = t.replace(/\s+/g, ' ').trim();
  const m = /^.{20,}?[.!?](?=\s|$)/.exec(flat);
  const s = m ? m[0] : flat;
  return s.length > 160 ? `${s.slice(0, 157).trim()}...` : s;
}

function reportFor(item: TimelineItem): string | undefined {
  return item.lane === 'report' ? item.id : item.linkedIds.find((l) => l.startsWith('DiagnosticReport/'));
}


export async function mockChat(req: ChatRequest, emit: Emit, data: MockDataLike): Promise<void> {
  try {
    if (req.screen === 'list') await listChat(req, emit, data);
    else await patientChat(req, emit, data);
  } finally {
    emit({ type: 'done' });
  }
}

async function listChat(req: ChatRequest, emit: Emit, data: MockDataLike) {
  const q = req.message.toLowerCase();
  if ((q.includes('lung') || q.includes('pet')) && !data.isMock) {
    const lung = data.patients.filter((p) => /lung/i.test(p.mainDiagnosis ?? '') && p.imageKinds.includes('PET/CT'));
    const hits = lung.length ? lung : data.patients.filter((p) => p.imageKinds.includes('PET/CT'));
    await tool(emit, 'search_fhir', 'Condition: lung cancer');
    await tool(emit, 'search_fhir', 'ImagingStudy: PET/CT');
    if (hits.length === 0) { await stream('No patient in the list has a PET/CT study, so I have nothing to show.', emit); return; }
    await tool(emit, 'filter_list', `${hits.length} patients`);
    emit({
      type: 'ui',
      action: {
        type: 'filter_list',
        patientIds: hits.map((p) => p.id),
        queries: [
          'GET /fhir/Condition?code:text=lung%20cancer&_count=50',
          `GET /fhir/ImagingStudy?modality=PT&subject=${hits.slice(0, 3).map((p) => `Patient/${p.id}`).join(',')}${hits.length > 3 ? ',...' : ''}`,
        ],
        reasons: Object.fromEntries(hits.map((p) => [p.id, `Matched: ${p.mainDiagnosis ?? 'PET/CT on record'} · PET/CT`])),
      },
    });
    await stream(`${hits.length} patient${hits.length === 1 ? '' : 's'} match. The list now shows only ${hits.length === 1 ? 'that patient' : 'them'}, with the searches that were run.`, emit);
    return;
  }
  if (q.includes('lung') || q.includes('pet')) {
    await tool(emit, 'search_fhir', 'Condition: lung cancer');
    await tool(emit, 'search_fhir', 'ImagingStudy: PET');
    await tool(emit, 'filter_list', '2 patients');
    emit({
      type: 'ui',
      action: {
        type: 'filter_list',
        patientIds: ['siimandy', 'siimjoe'],
        queries: [
          'GET /fhir/Condition?code:text=lung%20cancer&_count=50',
          'GET /fhir/ImagingStudy?modality=PT&subject=Patient/siimandy,Patient/siimjoe',
        ],
        reasons: { siimandy: 'Matched: lung cancer · 2 PET/CT', siimjoe: 'Matched: lung adenocarcinoma · 1 PET/CT' },
      },
    });
    await stream('2 patients match: Andy and Joe. The list now shows only them, with the searches that were run.', emit);
    return;
  }
  await stream('This demo answers a few prepared questions. Try the example above: it filters the list and shows the FHIR searches.', emit);
}

async function patientChat(req: ChatRequest, emit: Emit, data: MockDataLike) {
  const pid = req.patientId ?? 'siimandy';
  const items = data.timeline.items;
  const viewable = items.filter((i) => i.viewable && i.lane === 'imaging');
  const pet = viewable.filter((i) => i.label === 'PET/CT' || i.modality === 'PT');
  // Oldest and newest PET/CT (the baseline and the latest follow-up).
  const pair = pet.length >= 2 ? [pet[0]!, pet[pet.length - 1]!] : viewable.slice(-2);
  const q = req.message.toLowerCase();
  const asksPet = q.includes('pet');

  if (req.kind === 'summary') {
    await tool(emit, 'get_reports', pid);
    await tool(emit, 'summarize', pid);
    if (data.isMock && pid === 'siimandy') {
      await stream(
        'Chest CT in January 2025 showed a 3.2 cm right upper lobe mass with an enlarged right hilar node [[DiagnosticReport/siimandy-ct1]]. ' +
        'Biopsy confirmed non-small cell lung carcinoma [[DiagnosticReport/siimandy-path]]. ' +
        'The oncology visit note of 30 January records an elevated CEA of 18.4 ng/mL. ' +
        'Baseline PET/CT showed intense FDG uptake in the mass and hilar node with no distant disease [[DiagnosticReport/siimandy-pet1]], and the bone scan was negative [[DiagnosticReport/siimandy-bone1]]. ' +
        'Concurrent chemoradiation was completed in May [[DiagnosticReport/siimandy-treat]]. ' +
        'Post-treatment PET/CT in July showed a favorable response [[DiagnosticReport/siimandy-pet2]]. ' +
        'The tumor marker CEA peaked at 22.1 ng/mL in February and fell to 3.1 ng/mL by September, in line with the imaging response.',
        emit,
      );
      return;
    }
    const withText = items.filter((i) => (i.lane === 'report' || i.lane === 'pathology') && i.hasReportText);
    if (withText.length === 0) { await stream('No report text is recorded for this patient yet. The timeline above shows what is on file.', emit); return; }
    const lines = withText.slice(-3).map((r) => `${r.date}: ${firstSentence(data.reports[r.id]?.text ?? '') || r.title} [[${r.id}]]`);
    await stream(`Most recent reports on record (${withText.length} with text):\n${lines.join('\n')}`, emit);
    return;
  }

  if (req.kind === 'summarize') {
    const all = (req.summarizeItemIds ?? []).map((id) => items.find((i) => i.id === id)).filter((x): x is TimelineItem => !!x);
    const picked = all.length > 12 ? all.slice(-12) : all;
    if (picked.length === 0) { await stream('There is nothing to summarize yet.', emit); return; }
    await tool(emit, 'summarize_selection', `${all.length} items`);
    await stream(all.length > 12 ? `Here is a summary of the 12 most recent of ${all.length} items.` : `Here is a summary of the ${picked.length} item${picked.length === 1 ? '' : 's'}.`, emit);
    emit({ type: 'selection_summary', result: buildSelectionSummary(picked, data.reports, items, req.anchorItemId ?? null) });
    return;
  }

  if (/\b(show|zoom)\b.*\b(all|everything|full)\b|\bzoom out\b|\breset\b.*\b(range|zoom)\b/.test(q) && !/\b(19|20)\d\d\b/.test(q)) {
    await tool(emit, 'set_time_range', 'all');
    emit({ type: 'ui', action: { type: 'set_time_range', from: null, to: null } });
    await stream('Showing the whole record.', emit);
    return;
  }
  const yr = /\b(?:show|zoom(?:\s+to)?|go\s+to)\s+(?:the\s+year\s+|year\s+)?((?:19|20)\d\d)\b/.exec(q);
  if (yr) {
    const y = yr[1]!;
    const n = items.filter((i) => i.date <= `${y}-12-31` && (i.endDate ?? i.date) >= `${y}-01-01`).length;
    if (n === 0) { await stream(`Nothing is recorded in ${y}, so I left the view as it is.`, emit); return; }
    await tool(emit, 'set_time_range', `${y}`);
    emit({ type: 'ui', action: { type: 'set_time_range', from: `${y}-01-01`, to: `${y}-12-31` } });
    await stream(`Zoomed to ${y}: ${n} item${n === 1 ? '' : 's'} in view.`, emit);
    return;
  }

  if (q.includes('open') && q.includes('latest')) {
    const wantsCt = q.includes('ct');
    const plainCt = viewable.filter((i) => i.label === 'CT');
    const cand = wantsCt ? (plainCt.length ? plainCt : viewable.filter((i) => i.modality === 'CT' && i.label !== 'PET/CT')) : viewable;
    const target = cand[cand.length - 1];
    if (!target) { await stream('I could not find a matching study for this patient.', emit); return; }
    const rid = reportFor(target);
    await tool(emit, 'open_study', target.title);
    emit({ type: 'ui', action: { type: 'open_study', itemId: target.id } });
    await stream(`Opened the latest ${wantsCt ? 'CT' : 'study'}: ${target.title} (${target.date}).${rid ? ` [[${rid}]]` : ''}`, emit);
    return;
  }

  if (q.includes('compare') || q.includes('side by side')) {
    const [a, b] = pair;
    if (!a || !b || (asksPet && pet.length < 2)) { await stream(asksPet ? 'This patient has fewer than two PET/CT scans to compare.' : 'This patient has fewer than two comparable studies.', emit); return; }
    await tool(emit, 'compare', `${a.date} vs ${b.date}`);
    emit({ type: 'ui', action: { type: 'compare', itemIds: [a.id, b.id] } });
    await stream(`Comparing ${a.title} (${a.date}) on the left with ${b.title} (${b.date}) on the right. The newer report is on the right. [[${reportFor(b)}]]`, emit);
    return;
  }

  if (q.includes('respond') || q.includes('tumor') || q.includes('response')) {
    const [a, b] = pair;
    const ra = a && reportFor(a);
    const rb = b && reportFor(b);
    if (!a || !b || !ra || !rb || (asksPet && pet.length < 2)) { await stream('The record does not have two comparable PET/CT studies with reports, so I cannot answer this.', emit); return; }
    await tool(emit, 'get_reports', pid);
    await tool(emit, 'open_study', b.title);
    emit({ type: 'ui', action: { type: 'open_study', itemId: b.id } });
    const text = data.isMock && pid === 'siimandy'
      ? `The right upper lobe mass decreased markedly in size and FDG uptake between the baseline [[${ra}]] and post-treatment [[${rb}]] scans, and the hilar node is no longer FDG-avid.`
      : `Baseline: ${firstSentence(data.reports[ra]?.text ?? '')} [[${ra}]] Latest: ${firstSentence(data.reports[rb]?.text ?? '')} [[${rb}]]`;
    await stream(text, emit);
    return;
  }

  await tool(emit, 'get_reports', pid);
  await stream('I could not find that in the record. Try one of the examples above.', emit);
}

// ---------- Summarize selected (mock) ----------

function sentences(t: string, max: number): string[] {
  return (t.match(/[^.]+\./g) ?? [t]).map((s) => s.trim()).filter(Boolean).slice(0, max);
}

function kindOf(it: TimelineItem): string {
  switch (it.lane) {
    case 'imaging': return it.label;
    case 'report': return 'Report';
    case 'pathology': return 'Pathology';
    case 'diagnosis': return 'Diagnosis';
    case 'encounter': return 'Visit';
    case 'lab': return it.label;
    case 'medication': return 'Medication';
  }
}

function buildSelectionSummary(picked: TimelineItem[], reports: Record<string, { text: string }>, all: TimelineItem[], anchorId: string | null): SelectionSummary {
  const sel = [...picked].sort((a, b) => a.date.localeCompare(b.date));
  const factsOf = (it: TimelineItem): string[] => {
    switch (it.lane) {
      case 'lab': {
        const series = all.filter((i) => i.lane === 'lab' && i.label === it.label);
        const k = series.findIndex((i) => i.id === it.id);
        const prev = k > 0 ? series[k - 1] : undefined;
        const facts = [`${it.value} ${it.unit ?? ''}`.trim()];
        if (it.refHigh !== null) facts.push((it.value ?? 0) > it.refHigh ? `Above reference (up to ${it.refHigh})` : `Within reference (up to ${it.refHigh})`);
        if (prev) facts.push(`Was ${prev.value} on ${prev.date}`);
        return facts;
      }
      case 'medication':
        return [it.title, `${it.date} to ${it.endDate ?? 'ongoing'}`];
      case 'encounter':
        return sentences(reports[it.id]?.text ?? '', 3);
      case 'diagnosis':
        return [it.title];
      default: {
        const rid = it.lane === 'report' ? it.id : it.linkedIds.find((l) => l.startsWith('DiagnosticReport/'));
        const txt = rid ? reports[rid]?.text ?? '' : '';
        return txt ? sentences(txt, 3) : ['No report text is recorded.'];
      }
    }
  };
  const rows = sel.map((it) => ({ itemId: it.id, date: it.date, kind: kindOf(it), keyFacts: factsOf(it).slice(0, 3) }));

  const course: FocusPoint[] = [];
  course.push({ text: `The ${sel.length} selected items run from ${sel[0]!.date} to ${sel[sel.length - 1]!.date}.`, citeIds: [sel[0]!.id, sel[sel.length - 1]!.id] });
  const labLabels = [...new Set(sel.filter((i) => i.lane === 'lab').map((i) => i.label))];
  for (const label of labLabels) {
    const pts = sel.filter((i) => i.lane === 'lab' && i.label === label);
    const a = pts[0]!, b = pts[pts.length - 1]!;
    course.push(pts.length > 1
      ? { text: `${label} went from ${a.value} to ${b.value} ${b.unit ?? ''} between ${a.date} and ${b.date}.`, citeIds: [a.id, b.id] }
      : { text: `${label} was ${a.value} ${a.unit ?? ''} on ${a.date}${a.refHigh !== null ? ((a.value ?? 0) > a.refHigh ? ', above the reference' : ', within the reference') : ''}.`, citeIds: [a.id] });
  }
  for (const it of sel.filter((i) => i.lane === 'imaging' || i.lane === 'report' || i.lane === 'pathology' || i.lane === 'encounter').slice(0, 2)) {
    const f = factsOf(it)[0];
    if (f) course.push({ text: `${it.title} (${it.date}): ${f}`, citeIds: [it.id] });
  }
  for (const it of sel.filter((i) => i.lane === 'medication').slice(0, 1)) {
    course.push({ text: `${it.label} started on ${it.date}${it.endDate ? ` and stopped on ${it.endDate}` : ' and is still ongoing'}.`, citeIds: [it.id] });
  }

  const suggestions: FocusPoint[] = [];
  const hasLab = sel.some((i) => i.lane === 'lab');
  const hasImg = sel.some((i) => i.lane === 'imaging' || i.lane === 'report');
  const hasMed = sel.find((i) => i.lane === 'medication');
  if (hasLab && hasImg) suggestions.push({ text: 'Check whether the marker trend agrees with the imaging change between these dates.', citeIds: [sel.find((i) => i.lane === 'lab')!.id] });
  if (hasMed) suggestions.push({ text: `Look at the first imaging study after ${hasMed.label} started to judge its effect.`, citeIds: [hasMed.id] });
  if (suggestions.length === 0) suggestions.push({ text: 'Open each item in the table to confirm the details in the source record.', citeIds: [] });

  // 2. What to look at now: facts from the record before the anchor study (mock: derived from the selected items only).
  const anchor = (anchorId ? all.find((i) => i.id === anchorId) : undefined) ?? [...sel].reverse().find((i) => i.lane === 'imaging') ?? null;
  const before = anchor ? sel.filter((i) => i.date < anchor.date) : sel;
  const lookAt: FocusPoint[] = [];
  const prevImg = [...before].reverse().find((i) => i.lane === 'imaging');
  if (prevImg) {
    const f = factsOf(prevImg)[0];
    lookAt.push({ text: `Compare with the previous ${prevImg.label} on ${prevImg.date}${f ? `: ${f}` : ''}`, citeIds: [prevImg.id] });
  }
  const med = before.find((i) => i.lane === 'medication');
  if (med) lookAt.push({ text: `${med.label} started on ${med.date}${med.endDate ? ` and stopped on ${med.endDate}` : ' and is still ongoing'}; judge the change against that period.`, citeIds: [med.id] });
  for (const label of labLabels.slice(0, 1)) {
    const pts = before.filter((i) => i.lane === 'lab' && i.label === label);
    const a = pts[0], b = pts[pts.length - 1];
    if (a && b && a !== b) lookAt.push({ text: `${label} went from ${a.value} to ${b.value} ${b.unit ?? ''} up to ${b.date}.`, citeIds: [a.id, b.id] });
  }
  if (lookAt.length === 0) lookAt.push({ text: 'No earlier findings are recorded in the selected items.', citeIds: [] });

  // 3. Superseded by later records (mock: an earlier statement replaced by a later one from the selected items).
  const superseded: SupersededRow[] = [];
  const imgs = sel.filter((i) => i.lane === 'imaging' && i.linkedIds.length > 0);
  const last = imgs[imgs.length - 1];
  for (const k of imgs.slice(0, -1).slice(-3)) {
    const fa = factsOf(k)[0], fb = last ? factsOf(last)[0] : undefined;
    if (last && fa && fb && !fa.startsWith('No report') && fa !== fb && k.date < last.date) superseded.push({ was: fa, wasCiteIds: [k.id], now: fb, nowCiteIds: [last.id] });
  }
  for (const label of [...new Set(all.filter((i) => i.lane === 'lab').map((i) => i.label))].slice(0, 2)) {
    const pts = all.filter((i) => i.lane === 'lab' && i.label === label);
    const a = pts[0], b = pts[pts.length - 1];
    if (a && b && a.date < b.date) superseded.push({ was: `${label} ${a.value} ${a.unit ?? ''} on ${a.date}`.trim(), wasCiteIds: [a.id], now: `${label} ${b.value} ${b.unit ?? ''} on ${b.date}`.trim(), nowCiteIds: [b.id] });
  }

  const clinicalHistory = course.slice(0, 3).map((c) => c.text.replace(/\s+/g, ' ').trim()).join(' ');
  return { itemIds: sel.map((i) => i.id), anchorItemId: anchor?.id ?? null, course: course.slice(0, 4), lookAt: lookAt.slice(0, 3), superseded: superseded.slice(0, 3), rows, suggestions: suggestions.slice(0, 3), clinicalHistory };
}
