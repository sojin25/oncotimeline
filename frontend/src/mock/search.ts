import type { SearchRequest, SearchResponse } from '@/types/api';

/** Mock mode: one fixed answer for any question (same shape as POST /api/search). */
export function mockSearch(_req: SearchRequest): SearchResponse {
  return {
    answer: '2 patients match: lung cancer with a PET/CT study.',
    queries: ['Condition?code:text=lung&_count=200', 'ImagingStudy?modality=PT&_count=200'],
    matches: [
      { patientId: 'siimandy', reason: 'Lung cancer · PET/CT 2000-04-19' },
      { patientId: 'siimjoe', reason: 'Lung adenocarcinoma · PET/CT 2001-02-06' },
    ],
    total: 2,
    meta: { model: 'mock', modelLabel: 'Mock (no AI)', costUsd: 0, cached: false, patientSpentUsd: 0, patientLimitUsd: 3, totalSpentUsd: 0, totalLimitUsd: 60 },
  };
}
