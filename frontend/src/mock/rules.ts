import type { Rule, RuleProposal, RulesResponse } from '@/types/api';

const SRC = 'Suggested by I. Shaikh (BIDMC), 2026-12-01';
const base = { enabled: true, builtin: true, source: SRC, createdBy: 'builtin', createdAt: '2026-12-01' } as const;

/** Mock mode: the 7 built-in rules (same shape as GET /api/rules). */
export const MOCK_RULES: Rule[] = [
  { ...base, id: 'chemo-before-pet', appliesTo: ['PET'], lookFor: 'medication', timing: 'ended_before', windowDays: 14, threshold: null,
    names: ['carboplatin', 'cisplatin', 'paclitaxel', 'docetaxel', 'pemetrexed', 'gemcitabine', 'etoposide', 'doxorubicin', 'cyclophosphamide'],
    title: 'Chemotherapy ended {days} days before this scan', why: '{names} ended {date}. Marrow or treatment-related uptake is possible within 14 days.' },
  { ...base, id: 'steroid-before-pet', appliesTo: ['PET'], lookFor: 'medication', timing: 'ended_before', windowDays: 7, threshold: null,
    names: ['dexamethasone', 'prednisone', 'prednisolone', 'methylprednisolone', 'hydrocortisone'],
    title: 'Steroid course ended {days} days before this scan', why: '{names} ended {date}. Steroids may change glucose handling and FDG uptake within 7 days.' },
  { ...base, id: 'glucose-around-pet', appliesTo: ['PET'], lookFor: 'lab', timing: 'around', windowDays: 1, threshold: { op: '>=', value: 200, unit: 'mg/dL' },
    names: ['glucose'], title: 'Glucose {value} {unit} on {date}', why: 'A glucose of 200 mg/dL or more within 1 day of the scan may lower FDG uptake in tumor and raise it in muscle.' },
  { ...base, id: 'gcsf-before-pet', appliesTo: ['PET'], lookFor: 'medication', timing: 'ended_before', windowDays: 14, threshold: null,
    names: ['filgrastim', 'pegfilgrastim', 'g-csf'], title: 'G-CSF given {days} days before this scan', why: '{names} ended {date}. Diffuse marrow and spleen uptake may be increased within 14 days.' },
  { ...base, id: 'biopsy-before-pet', appliesTo: ['PET'], lookFor: 'pathology', timing: 'ended_before', windowDays: 42, threshold: null,
    names: [], title: 'Biopsy {days} days before this scan', why: 'A biopsy on {date} may cause local inflammatory uptake for several weeks.' },
  { ...base, id: 'radiation-before-pet', appliesTo: ['PET'], lookFor: 'medication', timing: 'ended_before', windowDays: 90, threshold: null,
    names: ['radiation', 'radiotherapy'], title: 'Radiation ended {days} days before this scan', why: '{names} ended {date}. Radiation-related inflammation may show uptake for months.' },
  { ...base, id: 'immunotherapy-before-pet', appliesTo: ['PET'], lookFor: 'medication', timing: 'started_before', windowDays: 180, threshold: null,
    names: ['pembrolizumab', 'nivolumab', 'atezolizumab', 'durvalumab', 'ipilimumab'], title: 'Immunotherapy started {days} days before this scan',
    why: '{names} started {date}. Inflammation such as pneumonitis may be confusing within 180 days.' },
];

export const MOCK_RULES_RESPONSE: RulesResponse = { rules: MOCK_RULES, canEdit: true };

/** Mock mode: one fixed proposal for any sentence (same shape as POST /api/rules/propose). */
export const MOCK_PROPOSAL: RuleProposal = {
  rule: {
    id: 'creatinine-before-ct', enabled: true, builtin: false, appliesTo: ['CT'], lookFor: 'lab', names: ['creatinine'],
    timing: 'around', windowDays: 30, threshold: { op: '>', value: 1.5, unit: 'mg/dL' },
    title: 'Creatinine {value} {unit} {days} days from this scan', why: 'Creatinine above 1.5 mg/dL on {date} may matter before contrast.',
    source: '', createdBy: 'chat', createdAt: '2026-12-01',
  },
  test: {
    patientsChecked: 50, scansChecked: 6, hitCount: 2, truncated: false,
    hits: [
      { patientId: 'siimjoe', patientName: 'Joe', itemId: 'ImagingStudy/siimjoe-ct1', scanLabel: 'CT 2024-02-06', title: 'Creatinine 1.8 mg/dL 12 days from this scan', days: 12, sourceIds: [] },
      { patientId: 'siimandy', patientName: 'Andy', itemId: 'ImagingStudy/siimandy-ct1', scanLabel: 'CT 2025-01-14', title: 'Creatinine 1.6 mg/dL 3 days from this scan', days: 3, sourceIds: [] },
    ],
  },
  note: 'Flags a CT when a creatinine above 1.5 mg/dL was measured within 30 days either side. Assumption: "last 30 days" was read as 30 days before or after the scan.',
  meta: { model: 'mock', modelLabel: 'Mock (no AI)', costUsd: 0, cached: false, patientSpentUsd: 0, patientLimitUsd: 3, totalSpentUsd: 0, totalLimitUsd: 60 },
};
