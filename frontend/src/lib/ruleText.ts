import type { Rule } from '@/types/api';

/** Fill a title/why template so it reads naturally without a scan: "Chemotherapy ended N days before this scan". */
export function readable(template: string, rule: Pick<Rule, 'names' | 'threshold'>): string {
  return template
    .replace(/\{days\}/g, 'N')
    .replace(/\{date\}/g, '[date]')
    .replace(/\{names\}/g, rule.names.length ? rule.names.slice(0, 3).join(', ') + (rule.names.length > 3 ? ', …' : '') : 'the item')
    .replace(/\{value\}/g, 'X')
    .replace(/\{unit\}/g, rule.threshold?.unit ?? '');
}

export function timingText(rule: Pick<Rule, 'timing' | 'windowDays' | 'threshold' | 'lookFor'>): string {
  const w = rule.windowDays;
  const days = `${w} day${w === 1 ? '' : 's'}`;
  const when = rule.timing === 'ended_before' ? `ended within ${days} before the scan`
    : rule.timing === 'started_before' ? `started within ${days} before the scan`
    : `within ${days} either side of the scan`;
  const th = rule.threshold ? ` · value ${rule.threshold.op} ${rule.threshold.value} ${rule.threshold.unit}` : '';
  return `${when}${th}`;
}

export const LOOK_FOR_WORD: Record<Rule['lookFor'], string> = {
  medication: 'medication', lab: 'lab result', pathology: 'pathology (biopsy)', encounter: 'visit note',
};
