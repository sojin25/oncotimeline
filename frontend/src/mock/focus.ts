import type { FocusResult, FocusTarget, TimelineItem } from '@/types/api';
import type { MockDataLike } from './chat';

// Hand-written focus results for Andy, keyed by event key (the part after "<patient>-").
const ANDY: Record<string, { what: string; rel: [string, string][]; look: [string, string[]][] }> = {
  ct1: { what: 'The first imaging study. It found the lung mass that started the workup.',
    rel: [['path', 'Biopsy of the mass seen on this CT'], ['pet1', 'Staging study done next']],
    look: [['Size and margin of the right upper lobe mass', ['ct1']], ['The enlarged right hilar lymph node', ['ct1']]] },
  path: { what: 'The tissue diagnosis. It confirms what the mass is.',
    rel: [['ct1', 'Shows the lesion that was biopsied'], ['pet1', 'Staging after the diagnosis']],
    look: [['The final diagnosis line: non-small cell lung carcinoma', ['path']]] },
  pet1: { what: 'The baseline staging study, before treatment.',
    rel: [['ct1', 'Where the mass was first seen'], ['bone1', 'Second staging study, for bone'], ['pet2', 'Follow-up to compare against']],
    look: [['FDG uptake in the mass and the hilar node', ['pet1']], ['Whether any distant site takes up FDG', ['pet1']]] },
  bone1: { what: 'A staging study that checks for spread to bone.',
    rel: [['pet1', 'Staging study from the same month'], ['pet2', 'Latest whole-body study']],
    look: [['Any focal uptake that suggests bone metastasis', ['bone1']]] },
  pet2: { what: 'The follow-up study after treatment. It answers: did the treatment work?',
    rel: [['pet1', 'Baseline to compare against'], ['path', 'The diagnosis being treated'], ['treat', 'The treatment that was given']],
    look: [['Change in size and FDG uptake of the right upper lobe mass', ['pet2', 'pet1']], ['Whether the right hilar node is still FDG-avid', ['pet2']], ['Any new lesion since the baseline', ['pet2']]] },
};

function keyOf(id: string, pid: string): string {
  const k = id.split('/')[1]?.replace(`${pid}-`, '') ?? '';
  return k.replace(/-slide$/, '');
}

function firstSentence(t: string): string {
  const flat = t.replace(/\s+/g, ' ').trim();
  const m = /^.{20,}?[.!?](?=\s|$)/.exec(flat);
  const s = m ? m[0] : flat;
  return s.length > 160 ? `${s.slice(0, 157).trim()}...` : s;
}

export function mockFocus(patientId: string, target: FocusTarget, data: MockDataLike): FocusResult {
  const items = data.timeline.items;
  const reportIdOf = (key: string): string | undefined => items.find((i) => i.id === `DiagnosticReport/${patientId}-${key}`)?.id;
  const find = (id: string): TimelineItem | undefined => items.find((i) => i.id === id);

  if (target.kind === 'compare') {
    const [a, b] = target.itemIds;
    const linked = (id: string) => find(id)?.linkedIds.find((l) => l.startsWith('DiagnosticReport/'));
    const ra = (data.isMock ? reportIdOf(keyOf(a, patientId)) : undefined) ?? linked(a) ?? a;
    const rb = (data.isMock ? reportIdOf(keyOf(b, patientId)) : undefined) ?? linked(b) ?? b;
    const ka = keyOf(a, patientId);
    const kb = keyOf(b, patientId);
    if (data.isMock && patientId === 'siimandy' && ka === 'pet1' && kb === 'pet2') {
      return {
        kind: 'compare', targetIds: [a, b], what: 'Baseline vs post-treatment FDG PET/CT.', related: [],
        sections: [
          { heading: 'Same', points: [{ text: 'Same type of study and body coverage. No distant FDG-avid disease on either scan.', citeIds: [ra, rb] }] },
          { heading: 'Changed', points: [
            { text: 'Right upper lobe mass: smaller, with much lower FDG uptake.', citeIds: [rb] },
            { text: 'Right hilar node: FDG-avid before, not avid now.', citeIds: [ra, rb] }] },
          { heading: 'Now', points: [{ text: 'Favorable response to treatment. No new lesion reported.', citeIds: [rb] }] },
        ],
      };
    }
    const ta = data.reports[ra];
    const tb = data.reports[rb];
    return {
      kind: 'compare', targetIds: [a, b], what: 'Comparison of the two selected studies.', related: [],
      sections: [
        { heading: 'Same', points: [{ text: 'Both studies are on record for this patient and have a report.', citeIds: [ra, rb] }] },
        { heading: 'Changed', points: [{ text: `Earlier: ${firstSentence(ta?.text ?? '') || 'no report text'}`, citeIds: [ra] }, { text: `Later: ${firstSentence(tb?.text ?? '') || 'no report text'}`, citeIds: [rb] }] },
        { heading: 'Now', points: [{ text: 'The latest report is the current state in the record.', citeIds: [rb] }] },
      ],
    };
  }

  if (target.kind === 'range') {
    const inside = items.filter((i) => i.date >= target.from && i.date <= target.to);
    return {
      kind: 'range', targetIds: inside.map((i) => i.id), what: `${inside.length} items between ${target.from} and ${target.to}.`,
      related: inside.map((i) => ({ itemId: i.id, why: i.title })),
      sections: [{ heading: 'What to look for', points: [{ text: 'Read the reports in order to follow what happened in this period.', citeIds: inside.filter((i) => i.lane === 'report').map((i) => i.id) }] }],
    };
  }

  const item = find(target.itemId);
  const key = keyOf(target.itemId, patientId);
  const hand = data.isMock && patientId === 'siimandy' ? ANDY[key] : undefined;
  if (hand) {
    return {
      kind: 'item', targetIds: [target.itemId], what: hand.what,
      related: hand.rel.flatMap(([k, why]) => { const id = reportIdOf(k); return id ? [{ itemId: id, why }] : []; }),
      sections: [{ heading: 'What to look for', points: hand.look.map(([text, keys]) => ({ text, citeIds: keys.flatMap((k) => reportIdOf(k) ?? []) })) }],
    };
  }
  if (item && (item.lane === 'lab' || item.lane === 'encounter' || item.lane === 'medication')) {
    const t = Date.parse(item.date);
    const near = items
      .filter((i) => i.lane === 'imaging' || i.lane === 'report' || i.lane === 'pathology')
      .map((i) => ({ i, d: Date.parse(i.date) - t }))
      .sort((a, b) => Math.abs(a.d) - Math.abs(b.d))
      .filter((x, k, arr) => !arr.slice(0, k).some((y) => y.i.linkedIds.includes(x.i.id)))
      .slice(0, 3);
    const when = (d: number) => {
      const days = Math.round(Math.abs(d) / 86_400_000);
      return days === 0 ? 'Same day' : `${days} days ${d < 0 ? 'before' : 'after'} this item`;
    };
    const related = near.map(({ i, d }) => ({ itemId: i.id, why: `${i.title}: ${when(d)}` }));
    const cite = near.filter(({ i }) => i.n !== null).slice(0, 2).map(({ i }) => i.id);
    if (item.lane === 'lab') {
      const series = items.filter((i) => i.lane === 'lab' && i.label === item.label);
      const k = series.findIndex((i) => i.id === item.id);
      const prev = k > 0 ? series[k - 1] : undefined;
      const high = item.refHigh !== null && (item.value ?? 0) > item.refHigh;
      const pts = [
        { text: `${item.label} is ${item.value} ${item.unit ?? ''}${item.refHigh !== null ? (high ? `, above the reference of ${item.refHigh}` : `, within the reference (up to ${item.refHigh})`) : ''}.`, citeIds: [] as string[] },
        ...(prev ? [{ text: `Previous value was ${prev.value} on ${prev.date}: ${(item.value ?? 0) > (prev.value ?? 0) ? 'rising' : 'falling'}.`, citeIds: [] as string[] }] : []),
        { text: 'Read it together with the nearest imaging reports before judging response or progression.', citeIds: cite },
      ];
      return { kind: 'item', targetIds: [item.id], what: `One ${item.label} blood result (${item.date}).`, related, sections: [{ heading: 'What to look for', points: pts }] };
    }
    if (item.lane === 'encounter') {
      const text = data.reports[item.id]?.text ?? '';
      return {
        kind: 'item', targetIds: [item.id], what: `A clinic visit note from ${item.date}.`, related,
        sections: [{ heading: 'What to look for', points: [
          { text: firstSentence(text) || 'The note has no text.', citeIds: [] },
          { text: 'Check whether the plan in this note matches the imaging and lab results around the same date.', citeIds: cite },
        ] }],
      };
    }
    return {
      kind: 'item', targetIds: [item.id], what: `${item.label}: ${item.date}${item.endDate ? ` to ${item.endDate}` : ', still ongoing'}.`, related,
      sections: [{ heading: 'What to look for', points: [
        { text: 'Compare imaging before the start and after the end of this period to see the effect.', citeIds: cite },
        { text: item.title, citeIds: [] },
      ] }],
    };
  }
  // Generic: related = linked items, then the nearest items by date.
  const t0 = item ? Date.parse(item.date) : 0;
  const linkedIds = item?.linkedIds ?? [];
  const nearest = item
    ? items
        .filter((i) => i.id !== item.id && !linkedIds.includes(i.id) && (i.lane === 'imaging' || i.lane === 'report' || i.lane === 'pathology' || i.lane === 'encounter'))
        .map((i) => ({ i, d: Math.abs(Date.parse(i.date) - t0) }))
        .sort((x, y) => x.d - y.d)
        .slice(0, 2)
    : [];
  const related = [
    ...linkedIds.map((id) => ({ itemId: id, why: 'Same event, linked record' })),
    ...nearest.map(({ i, d }) => {
      const days = Math.round(d / 86_400_000);
      return { itemId: i.id, why: `${i.title}: ${days === 0 ? 'same day' : `${days} days ${Date.parse(i.date) < t0 ? 'before' : 'after'}`}` };
    }),
  ];
  const rid = item?.lane === 'report' ? item.id : item?.linkedIds.find((l) => l.startsWith('DiagnosticReport/'));
  const text = rid ? data.reports[rid]?.text ?? '' : '';
  return {
    kind: 'item', targetIds: [target.itemId], what: item ? `${item.title} on ${item.date}.` : 'Selected item.', related,
    sections: [{ heading: 'What to look for', points: text ? [{ text: firstSentence(text), citeIds: rid ? [rid] : [] }] : [{ text: 'No report text is recorded for this item.', citeIds: [] }] }],
  };
}
