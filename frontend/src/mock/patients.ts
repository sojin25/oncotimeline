import type { Lane, PatientSummary, PatientTimeline, Report, Series, TimelineItem } from '@/types/api';

interface SeriesSpec { desc: string; modality: string; count: number; viewable?: boolean }

type Spec =
  | { kind: 'study'; key: string; date: string; label: string; title: string; modality: string; lane?: Lane; series: SeriesSpec[]; report?: { title: string; text: string } }
  | { kind: 'note'; key: string; date: string; title: string; text: string }
  | { kind: 'dx'; key: string; date: string; label: string; title: string; links: string[] }
  | { kind: 'enc'; key: string; date: string; label: string; title: string; text: string }
  | { kind: 'lab'; label: string; unit: string; refHigh: number | null; points: [string, number][] }
  | { kind: 'med'; key: string; date: string; endDate: string | null; label: string; title: string };

export interface MockPatient {
  timeline: PatientTimeline;
  reports: Record<string, Report>;       // by report item id
  series: Record<string, Series[]>;      // by studyUid
}

const EMPTY_TEXT = 'To be filled out by hand afterwards';

const BASE = { endDate: null, value: null, unit: null, refHigh: null, synthetic: false } as const;

/** synthetic = whether the clinical-record add-ons (encounter/lab/medication) are hand-made demo data. */
function build(summary: PatientSummary, specs: Spec[], synthetic = true): MockPatient {
  const pid = summary.id;
  const dateOf = (s: Spec) => (s.kind === 'lab' ? (s.points[0]?.[0] ?? '') : s.date);
  const sorted = [...specs].sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
  const items: TimelineItem[] = [];
  const reports: Record<string, Report> = {};
  const series: Record<string, Series[]> = {};
  const idsByKey: Record<string, string[]> = {};
  let n = 0;

  const addReport = (key: string, date: string, title: string, text: string, linked: string[]) => {
    const id = `DiagnosticReport/${pid}-${key}`;
    const empty = text.trim() === '' || text === EMPTY_TEXT;
    if (empty) text = '';
    n += 1;
    items.push({ id, lane: 'report', date, label: String(n), title, n, studyUid: null, modality: null, viewable: false, hasReportText: !empty, linkedIds: linked, ...BASE });
    reports[id] = { id, title, date, text, isEmpty: empty };
    (idsByKey[key] ??= []).push(id);
    return id;
  };

  for (const s of sorted) {
    if (s.kind === 'study') {
      const studyId = `ImagingStudy/${pid}-${s.key}${s.lane === 'pathology' ? '-slide' : ''}`;
      const studyUid = `1.2.mock.${pid}.${s.key}`;
      const reportId = s.report ? `DiagnosticReport/${pid}-${s.key}` : null;
      items.push({
        id: studyId, lane: s.lane ?? 'imaging', date: s.date, label: s.label, title: s.title, n: null,
        studyUid, modality: s.modality, viewable: true, hasReportText: false, linkedIds: reportId ? [reportId] : [], ...BASE,
      });
      series[studyUid] = s.series.map((x, i) => ({
        seriesUid: `${studyUid}.${i + 1}`, modality: x.modality, description: x.desc, instanceCount: x.count, viewable: x.viewable ?? true,
      }));
      (idsByKey[s.key] ??= []).push(studyId);
      if (s.report) addReport(s.key, s.date, s.report.title, s.report.text, [studyId]);
    } else if (s.kind === 'note') {
      addReport(s.key, s.date, s.title, s.text, []);
    } else if (s.kind === 'enc') {
      const id = `DocumentReference/${pid}-${s.key}`;
      items.push({ id, lane: 'encounter', date: s.date, label: s.label, title: s.title, n: null, studyUid: null, modality: null, viewable: false, hasReportText: true, linkedIds: [], ...BASE, synthetic });
      reports[id] = { id, title: s.title, date: s.date, text: s.text, isEmpty: false };
    } else if (s.kind === 'lab') {
      s.points.forEach(([date, value], k) => {
        items.push({
          id: `Observation/${pid}-${s.label.toLowerCase().replace(/[^a-z0-9]+/g, '')}-${k + 1}`, lane: 'lab', date, label: s.label,
          title: `${s.label} ${value} ${s.unit}`, n: null, studyUid: null, modality: null, viewable: false, hasReportText: false, linkedIds: [],
          endDate: null, value, unit: s.unit, refHigh: s.refHigh, synthetic,
        });
      });
    } else if (s.kind === 'med') {
      items.push({ id: `MedicationRequest/${pid}-${s.key}`, lane: 'medication', date: s.date, label: s.label, title: s.title, n: null, studyUid: null, modality: null, viewable: false, hasReportText: false, linkedIds: [], ...BASE, endDate: s.endDate, synthetic });
    }
  }
  for (const s of sorted) {
    if (s.kind !== 'dx') continue;
    const linked = s.links.flatMap((k) => idsByKey[k] ?? []);
    items.push({
      id: `Condition/${pid}-${s.key}`, lane: 'diagnosis', date: s.date, label: s.label, title: s.title, n: null,
      studyUid: null, modality: null, viewable: false, hasReportText: false, linkedIds: linked, ...BASE,
    });
  }
  items.sort((a, b) => a.date.localeCompare(b.date));
  return { timeline: { patient: summary, items, flags: [] }, reports, series };
}

const ctSeries: SeriesSpec[] = [{ desc: 'Axial lung window', modality: 'CT', count: 60 }, { desc: 'Coronal reformat', modality: 'CT', count: 40 }];
const petSeries: SeriesSpec[] = [
  { desc: 'Fused PET/CT axial', modality: 'PT', count: 80 },
  { desc: 'CT axial', modality: 'CT', count: 80 },
  { desc: 'MIP', modality: 'PT', count: 16 },
];

const andySummary: PatientSummary = {
  id: 'siimandy', name: 'Andy', source: 'siim', hasImages: true, mainDiagnosis: 'Lung cancer',
  imageKinds: ['CT', 'PET/CT', 'Bone scan'], reportCount: 9, studyCount: 6, gender: 'male', birthDate: '1958-04-12', hasClinical: true,
};
const joeSummary: PatientSummary = {
  id: 'siimjoe', name: 'Joe', source: 'siim', hasImages: true, mainDiagnosis: 'Lung adenocarcinoma',
  imageKinds: ['CT', 'PET/CT'], reportCount: 10, studyCount: 8, gender: 'male', birthDate: '1961-09-30', hasClinical: true,
};

// --- Synthetic clinical-record add-ons (encounters, labs, medication) ---------------

const ANDY_CLIN: Spec[] = [
  { kind: 'enc', key: 'e1', date: '2025-01-17', label: 'Clinic', title: 'Pulmonology clinic visit',
    text: 'Three months of dry cough and 4 kg weight loss. Former smoker, 40 pack-years. Chest CT from 3 days ago reviewed: right upper lobe mass. Plan: CT-guided biopsy this week; baseline tumor markers drawn today.' },
  { kind: 'enc', key: 'e2', date: '2025-01-30', label: 'Onc visit', title: 'Medical oncology visit (results)',
    text: 'Biopsy shows non-small cell lung carcinoma. CEA is elevated at 18.4 ng/mL. ECOG performance status 1. Staging PET/CT and bone scan ordered. Discussed likely need for combined chemotherapy and radiation.' },
  { kind: 'enc', key: 'e3', date: '2025-02-28', label: 'Staging', title: 'Staging review visit',
    text: 'PET/CT and bone scan reviewed: no distant disease. CEA 22.1 ng/mL, LDH 265 U/L, both mildly up. Case will go to tumor board. Pre-treatment pulmonary function acceptable.' },
  { kind: 'enc', key: 'e4', date: '2025-03-18', label: 'Chemo C1', title: 'Infusion visit, cycle 1',
    text: 'Carboplatin and pemetrexed cycle 1 given with concurrent radiation. No acute reaction. Antiemetics and folic acid started. CEA down to 15.0 ng/mL since the last visit.' },
  { kind: 'enc', key: 'e5', date: '2025-04-22', label: 'Tox check', title: 'Mid-treatment toxicity check',
    text: 'Mild esophagitis, grade 1; eating soft foods. WBC 3.9 and hemoglobin 10.9 g/dL: mild bone marrow suppression, expected on this regimen. No dose change. Weight stable.' },
  { kind: 'enc', key: 'e6', date: '2025-05-22', label: 'End RT', title: 'End of chemoradiation visit',
    text: 'Radiation and chemotherapy completed. Esophagitis improving. CEA 7.9 ng/mL, falling. Plan: restage with PET/CT in about 6 weeks, then start maintenance immunotherapy if responding.' },
  { kind: 'enc', key: 'e7', date: '2025-07-15', label: 'Follow-up', title: 'Post-treatment follow-up',
    text: 'PET/CT shows a favorable response. CEA 3.6 ng/mL, now in the normal range. Starting pembrolizumab. Counseled on immune-related side effects (cough, diarrhea, rash).' },
  { kind: 'enc', key: 'e8', date: '2025-09-16', label: 'Follow-up', title: 'Follow-up on immunotherapy',
    text: 'Tolerating pembrolizumab with mild fatigue only. CEA 3.1 ng/mL, hemoglobin recovered to 13.0 g/dL. Next imaging in 3 months.' },
  { kind: 'lab', label: 'CEA', unit: 'ng/mL', refHigh: 5.0, points: [['2025-01-17', 18.4], ['2025-02-28', 22.1], ['2025-03-18', 15.0], ['2025-05-22', 7.9], ['2025-07-15', 3.6], ['2025-09-16', 3.1]] },
  { kind: 'lab', label: 'CYFRA 21-1', unit: 'ng/mL', refHigh: 3.3, points: [['2025-01-17', 6.8], ['2025-02-28', 7.4], ['2025-04-22', 4.1], ['2025-07-15', 2.2], ['2025-09-16', 2.0]] },
  { kind: 'lab', label: 'Hemoglobin', unit: 'g/dL', refHigh: null, points: [['2025-01-17', 13.2], ['2025-03-18', 12.1], ['2025-04-22', 10.9], ['2025-05-22', 11.4], ['2025-07-15', 12.6], ['2025-09-16', 13.0]] },
  { kind: 'lab', label: 'WBC', unit: '10^9/L', refHigh: 11.0, points: [['2025-01-17', 7.2], ['2025-03-18', 6.8], ['2025-04-22', 3.9], ['2025-05-22', 4.6], ['2025-07-15', 6.5], ['2025-09-16', 6.9]] },
  { kind: 'lab', label: 'LDH', unit: 'U/L', refHigh: 250, points: [['2025-01-17', 210], ['2025-02-28', 265], ['2025-04-22', 232], ['2025-07-15', 205], ['2025-09-16', 190]] },
  { kind: 'med', key: 'm1', date: '2025-03-18', endDate: '2025-05-20', label: 'Carboplatin', title: 'Carboplatin AUC 5 IV, every 3 weeks (with radiation)' },
  { kind: 'med', key: 'm2', date: '2025-03-18', endDate: '2025-05-20', label: 'Pemetrexed', title: 'Pemetrexed 500 mg/m2 IV, every 3 weeks' },
  { kind: 'med', key: 'm4', date: '2025-06-02', endDate: '2025-07-01', label: 'Paclitaxel', title: 'Paclitaxel 80 mg/m2 IV, weekly (consolidation)' },
  { kind: 'med', key: 'm5', date: '2025-07-03', endDate: '2025-07-06', label: 'Dexamethasone', title: 'Dexamethasone 4 mg orally, short course for nausea' },
  { kind: 'med', key: 'm3', date: '2025-07-15', endDate: null, label: 'Pembrolizumab', title: 'Pembrolizumab 200 mg IV, every 3 weeks' },
];

const JOE_CLIN: Spec[] = [
  { kind: 'enc', key: 'e1', date: '2024-02-08', label: 'Clinic', title: 'Pulmonology clinic visit',
    text: 'Incidental left lower lobe nodule found on chest CT done for a persistent cough. Ex-smoker. PET/CT arranged. CEA drawn: 9.8 ng/mL, above normal.' },
  { kind: 'enc', key: 'e2', date: '2024-03-12', label: 'Surg consult', title: 'Thoracic surgery consultation',
    text: 'Biopsy shows adenocarcinoma, stage I on imaging. Fit for lobectomy. Surgery scheduled for April.' },
  { kind: 'enc', key: 'e3', date: '2024-04-22', label: 'Post-op', title: 'Post-operative visit',
    text: 'Recovering well after left lower lobectomy. Margins negative; sampled nodes negative. No adjuvant therapy needed. Surveillance CT every 3 months.' },
  { kind: 'enc', key: 'e4', date: '2024-10-14', label: 'Surveillance', title: 'Surveillance visit (6 months)',
    text: 'No symptoms. CT stable. CEA 2.3 ng/mL, normal. Continue surveillance.' },
  { kind: 'enc', key: 'e5', date: '2025-01-20', label: 'Surveillance', title: 'Surveillance visit (9 months)',
    text: 'New small right upper lobe nodule on CT. CEA has risen to 4.4 ng/mL, still within range but up from 2.3. Short-interval CT planned in 3 months.' },
  { kind: 'enc', key: 'e6', date: '2025-04-22', label: 'Progression', title: 'Visit for suspected progression',
    text: 'CT shows growth of the right upper lobe nodule and new mediastinal nodes. CEA 11.7 ng/mL and CYFRA 21-1 6.1 ng/mL, both clearly elevated. Referred to medical oncology.' },
  { kind: 'enc', key: 'e7', date: '2025-05-12', label: 'Onc plan', title: 'Medical oncology visit',
    text: 'Progression after surgery. Starting carboplatin, pemetrexed and pembrolizumab. Baseline LDH and blood counts acceptable.' },
  { kind: 'lab', label: 'CEA', unit: 'ng/mL', refHigh: 5.0, points: [['2024-02-08', 9.8], ['2024-04-22', 3.4], ['2024-07-12', 2.1], ['2024-10-14', 2.3], ['2025-01-20', 4.4], ['2025-04-22', 11.7]] },
  { kind: 'lab', label: 'CYFRA 21-1', unit: 'ng/mL', refHigh: 3.3, points: [['2024-02-08', 4.9], ['2024-07-12', 2.0], ['2025-01-20', 2.8], ['2025-04-22', 6.1]] },
  { kind: 'lab', label: 'LDH', unit: 'U/L', refHigh: 250, points: [['2024-02-08', 220], ['2024-10-14', 198], ['2025-04-22', 271], ['2025-05-12', 280]] },
  { kind: 'med', key: 'm1', date: '2025-05-12', endDate: null, label: 'Carboplatin', title: 'Carboplatin AUC 5 IV, every 3 weeks' },
  { kind: 'med', key: 'm2', date: '2025-05-12', endDate: null, label: 'Pemetrexed', title: 'Pemetrexed 500 mg/m2 IV, every 3 weeks' },
  { kind: 'med', key: 'm3', date: '2025-05-12', endDate: null, label: 'Pembrolizumab', title: 'Pembrolizumab 200 mg IV, every 3 weeks' },
];

const SALLY_CLIN: Spec[] = [
  { kind: 'enc', key: 'e1', date: '2025-01-10', label: 'Clinic', title: 'Breast clinic visit',
    text: 'Palpable left breast mass found on self-exam. Mammography and MRI ordered. CA 15-3 drawn as a baseline: 38 U/mL.' },
  { kind: 'enc', key: 'e2', date: '2025-02-20', label: 'Results', title: 'Results visit',
    text: 'Imaging and core biopsy reviewed with the patient. Plan: neoadjuvant chemotherapy, then surgery. CA 15-3 41 U/mL.' },
  { kind: 'enc', key: 'e3', date: '2025-04-30', label: 'Mid-chemo', title: 'Mid-treatment visit',
    text: 'Mass is smaller on exam. CA 15-3 29 U/mL, falling. Grade 1 neuropathy. Continue current regimen.' },
  { kind: 'enc', key: 'e4', date: '2025-07-15', label: 'Pre-op', title: 'Pre-operative visit',
    text: 'Chemotherapy completed. CA 15-3 22 U/mL, in range. Surgery planned for August.' },
  { kind: 'lab', label: 'CA 15-3', unit: 'U/mL', refHigh: 30, points: [['2025-01-10', 38], ['2025-02-20', 41], ['2025-04-30', 29], ['2025-07-15', 22]] },
  { kind: 'lab', label: 'Hemoglobin', unit: 'g/dL', refHigh: null, points: [['2025-01-10', 12.8], ['2025-04-30', 11.2], ['2025-07-15', 11.9]] },
  { kind: 'lab', label: 'WBC', unit: '10^9/L', refHigh: 11.0, points: [['2025-01-10', 6.9], ['2025-04-30', 4.2], ['2025-07-15', 5.8]] },
  { kind: 'med', key: 'm1', date: '2025-03-05', endDate: '2025-06-25', label: 'Doxorubicin + cyclophosphamide', title: 'Doxorubicin and cyclophosphamide, every 2 weeks' },
];

// Synthea mock patients: clinical lanes only, no imaging (not hand-made add-ons)
const syntheaClin = (n: string): Spec[] => [
  { kind: 'enc', key: 'e1', date: '2024-11-04', label: 'Visit', title: `${n}: annual check-up`, text: 'Routine annual visit. Vitals normal. Medications reviewed; no changes.' },
  { kind: 'enc', key: 'e2', date: '2025-02-10', label: 'Visit', title: `${n}: follow-up visit`, text: 'Follow-up of chronic condition. Blood pressure at goal. Labs ordered.' },
  { kind: 'enc', key: 'e3', date: '2025-06-02', label: 'Visit', title: `${n}: review visit`, text: 'Stable. Continue current therapy. Return in 6 months.' },
  { kind: 'lab', label: 'HbA1c', unit: '%', refHigh: 6.5, points: [['2024-11-04', 7.1], ['2025-02-10', 6.8], ['2025-06-02', 6.4]] },
  { kind: 'lab', label: 'Hemoglobin', unit: 'g/dL', refHigh: null, points: [['2024-11-04', 13.5], ['2025-06-02', 13.8]] },
  { kind: 'med', key: 'm1', date: '2024-11-04', endDate: null, label: 'Metformin', title: 'Metformin 500 mg twice daily' },
];

const andy = build(andySummary, [
  ...ANDY_CLIN,
  { kind: 'study', key: 'ct1', date: '2025-01-14', label: 'CT', title: 'Chest CT with contrast', modality: 'CT', series: ctSeries,
    report: { title: 'Chest CT with contrast', text: 'A 3.2 cm spiculated mass in the right upper lobe with an enlarged right hilar lymph node. Impression: suspicious for primary lung malignancy; tissue sampling recommended.' } },
  { kind: 'study', key: 'path', date: '2025-01-21', label: 'Biopsy', title: 'Lung biopsy (slide)', modality: 'SM', lane: 'pathology',
    series: [{ desc: 'H&E whole slide', modality: 'SM', count: 12 }],
    report: { title: 'Lung biopsy pathology', text: 'CT-guided core biopsy of the right upper lobe mass. Impression: non-small cell lung carcinoma.' } },
  { kind: 'note', key: 'consult', date: '2025-01-28', title: 'Oncology consultation', text: 'Patient seen after biopsy. Plan: staging with PET/CT and bone scan, then discuss chemoradiation at tumor board.' },
  { kind: 'study', key: 'pet1', date: '2025-02-10', label: 'PET/CT', title: 'FDG PET/CT (baseline)', modality: 'PT', series: petSeries,
    report: { title: 'FDG PET/CT (baseline)', text: 'Intense FDG uptake in the right upper lobe mass and the right hilar node. No distant FDG-avid disease.' } },
  { kind: 'study', key: 'bone1', date: '2025-02-24', label: 'Bone scan', title: 'Whole-body bone scan', modality: 'NM',
    series: [{ desc: 'Whole body anterior and posterior', modality: 'NM', count: 2 }],
    report: { title: 'Whole-body bone scan', text: 'No scintigraphic evidence of osseous metastasis.' } },
  { kind: 'study', key: 'skin', date: '2025-03-05', label: 'Skin', title: 'Skin photograph', modality: 'XC',
    series: [{ desc: 'Clinical photograph', modality: 'XC', count: 3 }],
    report: { title: 'Skin photograph', text: EMPTY_TEXT } },
  { kind: 'note', key: 'board', date: '2025-03-12', title: 'Tumor board note', text: 'Stage III disease without distant metastasis. Recommendation: concurrent chemoradiation.' },
  { kind: 'note', key: 'treat', date: '2025-05-20', title: 'Radiation oncology summary', text: 'Concurrent chemoradiation completed. Treatment was tolerated with mild esophagitis.' },
  { kind: 'study', key: 'pet2', date: '2025-07-08', label: 'PET/CT', title: 'FDG PET/CT (post-treatment)', modality: 'PT', series: petSeries,
    report: { title: 'FDG PET/CT (post-treatment)', text: 'Marked decrease in size and FDG uptake of the right upper lobe mass. The right hilar node is no longer FDG-avid. Impression: favorable response to treatment.' } },
  { kind: 'dx', key: 'dx', date: '2025-01-21', label: 'Lung cancer', title: 'Lung cancer', links: ['path'] },
]);

// Reading flags (mock): the post-treatment PET/CT follows paclitaxel and a short dexamethasone course.
andy.timeline.flags = [
  {
    id: 'ImagingStudy/siimandy-pet2:chemo', itemId: 'ImagingStudy/siimandy-pet2', kind: 'chemo', days: 7,
    title: 'Chemotherapy ended 7 days before this scan',
    detail: 'Paclitaxel ended 2025-07-01. Marrow or treatment-related uptake is possible within 14 days.',
    sourceIds: ['MedicationRequest/siimandy-m4'],
  },
  {
    id: 'ImagingStudy/siimandy-pet2:steroid', itemId: 'ImagingStudy/siimandy-pet2', kind: 'steroid', days: 2,
    title: 'Steroid course ended 2 days before this scan',
    detail: 'Dexamethasone ended 2025-07-06. Steroids may change FDG uptake in the days after a course.',
    sourceIds: ['MedicationRequest/siimandy-m5'],
  },
];

const joe = build(joeSummary, [
  ...JOE_CLIN,
  { kind: 'study', key: 'ct1', date: '2024-02-06', label: 'CT', title: 'Chest CT', modality: 'CT', series: ctSeries,
    report: { title: 'Chest CT', text: 'A 2.4 cm nodule in the left lower lobe. Impression: suspicious for primary lung cancer.' } },
  { kind: 'study', key: 'pet1', date: '2024-02-20', label: 'PET/CT', title: 'FDG PET/CT (staging)', modality: 'PT', series: petSeries,
    report: { title: 'FDG PET/CT (staging)', text: 'FDG-avid left lower lobe nodule. No nodal or distant metastasis.' } },
  { kind: 'study', key: 'path', date: '2024-03-01', label: 'Biopsy', title: 'Lung biopsy (slide)', modality: 'SM', lane: 'pathology',
    series: [{ desc: 'H&E whole slide', modality: 'SM', count: 12 }],
    report: { title: 'Lung biopsy pathology', text: 'Adenocarcinoma of the lung, acinar pattern.' } },
  { kind: 'note', key: 'surg', date: '2024-04-15', title: 'Left lower lobectomy', text: 'Left lower lobectomy with lymph node sampling. Margins negative.' },
  { kind: 'study', key: 'ct2', date: '2024-07-10', label: 'CT', title: 'Chest CT (3 months after surgery)', modality: 'CT', series: ctSeries,
    report: { title: 'Chest CT (3 months after surgery)', text: 'Post-surgical changes in the left lower lobe. No recurrence.' } },
  { kind: 'study', key: 'ct3', date: '2024-10-09', label: 'CT', title: 'Chest CT (6 months)', modality: 'CT', series: ctSeries,
    report: { title: 'Chest CT (6 months)', text: 'Stable post-surgical changes. No new nodules.' } },
  { kind: 'study', key: 'ct4', date: '2025-01-15', label: 'CT', title: 'Chest CT (9 months)', modality: 'CT', series: ctSeries,
    report: { title: 'Chest CT (9 months)', text: 'A new 1.1 cm nodule in the right upper lobe. Short-interval follow-up advised.' } },
  { kind: 'study', key: 'ct5', date: '2025-04-17', label: 'CT', title: 'Chest CT (progression)', modality: 'CT', series: ctSeries,
    report: { title: 'Chest CT (progression)', text: 'The right upper lobe nodule has grown to 2.0 cm with new mediastinal adenopathy. Impression: disease progression.' } },
  { kind: 'study', key: 'skin', date: '2025-04-30', label: 'Skin', title: 'Skin photograph', modality: 'XC',
    series: [{ desc: 'Clinical photograph', modality: 'XC', count: 2 }], report: { title: 'Skin photograph', text: '' } },
  { kind: 'note', key: 'plan', date: '2025-05-08', title: 'Oncology plan', text: 'Progression after surgery. Start systemic therapy; repeat imaging in 3 months.' },
  { kind: 'dx', key: 'dx', date: '2024-03-01', label: 'Adenocarcinoma', title: 'Lung adenocarcinoma', links: ['path'] },
]);

// --- Patient list -------------------------------------------------------------

const siimOthers: PatientSummary[] = [
  ['siimsally', 'Sally', 'Left breast mass', ['Mammography', 'MRI'], 16, 8, 'female'],
  ['siimneela', 'Neela', 'Squamous cell carcinoma of tongue', ['CT', 'PET/CT'], 8, 4, 'female'],
  ['siimravi', 'Ravi', 'Solitary pulmonary nodule', ['X-ray', 'CT'], 11, 5, 'male'],
  ['siimjean', 'Jean', null, ['PET/CT', 'RT plan'], 1, 3, 'female'],
  ['siimbibata', 'Bibata', null, ['Pathology'], 2, 1, 'male'],
  ['siimjessica', 'Jessica', 'Type 2 diabetes, hypertension', ['Ophthalmic'], 2, 2, 'female'],
  ['siimjames', 'James', 'Macular edema', ['OCT'], 2, 2, 'male'],
  ['siimthierry', 'Thierry', null, ['Dental CBCT'], 1, 1, 'male'],
].map(([id, name, dx, kinds, rc, sc, g]) => ({
  id: id as string, name: name as string, source: 'siim' as const, hasImages: true, mainDiagnosis: dx as string | null,
  imageKinds: kinds as string[], reportCount: rc as number, studyCount: sc as number, gender: g as string, birthDate: '1970-01-01', hasClinical: id === 'siimsally',
}));

const syntheaNames = ['Alma', 'Brent', 'Carla', 'Dario', 'Elena', 'Felix', 'Gina', 'Hugo', 'Irene', 'Jules', 'Kara', 'Leon', 'Mara', 'Nico', 'Opal', 'Pablo', 'Quinn', 'Rosa', 'Stan', 'Tess', 'Uma', 'Vince', 'Wendy', 'Xavier', 'Yara', 'Zane', 'Abby', 'Boris', 'Cleo', 'Dean', 'Edith', 'Floyd', 'Grace', 'Henry', 'Ivy', 'Jonah', 'Kira', 'Luis', 'Mina', 'Noel'];
const syntheaDx = ['Hypertension', 'Type 2 diabetes', 'Asthma', 'Chronic sinusitis', null, 'Prediabetes', 'Osteoarthritis', 'Anemia'];

const syntheaPatients: PatientSummary[] = syntheaNames.map((name, i) => ({
  id: `synthea-${name.toLowerCase()}`, name, source: 'synthea', hasImages: false, mainDiagnosis: syntheaDx[i % syntheaDx.length],
  imageKinds: [], reportCount: 1 + (i % 4), studyCount: 0, gender: i % 2 ? 'female' : 'male', birthDate: `19${50 + (i % 40)}-06-15`, hasClinical: i < 2,
}));

const detailed: Record<string, MockPatient> = { siimandy: andy, siimjoe: joe };

export const ALL_PATIENTS: PatientSummary[] = [
  andySummary, joeSummary, ...siimOthers, ...syntheaPatients,
];

const generated: Record<string, MockPatient> = {};

export function getMockPatient(id: string): MockPatient {
  const d = detailed[id];
  if (d) return d;
  const cached = generated[id];
  if (cached) return cached;
  const p = ALL_PATIENTS.find((x) => x.id === id) ?? ALL_PATIENTS[2]!;
  const specs: Spec[] = [];
  if (p.hasImages) {
    specs.push({ kind: 'study', key: 's1', date: '2025-03-10', label: p.imageKinds[0] ?? 'Image', title: `${p.imageKinds[0] ?? 'Imaging'} study`, modality: 'CT',
      series: [{ desc: 'Series 1', modality: 'CT', count: 30 }], report: { title: `${p.imageKinds[0] ?? 'Imaging'} report`, text: 'No acute abnormality is described. Details are not part of this mock.' } });
  }
  specs.push({ kind: 'note', key: 'n1', date: '2025-02-01', title: 'Clinic note', text: 'Routine visit. Condition reviewed and plan unchanged.' });
  if (p.mainDiagnosis) specs.push({ kind: 'dx', key: 'dx', date: '2025-01-10', label: p.mainDiagnosis.slice(0, 18), title: p.mainDiagnosis, links: ['n1'] });
  if (id === 'siimsally') specs.push(...SALLY_CLIN);
  if (p.source === 'synthea' && p.hasClinical) specs.push(...syntheaClin(p.name));
  const built = build(p, specs, p.source === 'siim');
  generated[id] = built;
  return built;
}
