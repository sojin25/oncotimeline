import type { TimelineItem } from '@/types/api';

export const DAY = 86_400_000;
export const MIN_SPAN = 3 * DAY;

export interface View { min: number; max: number }

/** Full extent of a patient's items, with a little padding (open medications get more room on the right). */
export function extentOf(items: TimelineItem[]): View {
  const times = items.flatMap((i) => [Date.parse(i.date), ...(i.endDate ? [Date.parse(i.endDate)] : [])]);
  const min = (times.length ? Math.min(...times) : Date.now()) - 14 * DAY;
  const openMed = items.some((i) => i.lane === 'medication' && !i.endDate);
  const max = (times.length ? Math.max(...times) : Date.now()) + (openMed ? 90 : 14) * DAY;
  return { min, max };
}

export const isoOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/**
 * The period where most of the record is (decision A, 2026-11-30): split the dated items wherever two
 * neighbours are more than a year apart and take the biggest group. Returns null when that group already
 * spans the whole record, so "All" stays the default for patients without far-off outliers.
 */
export function mainCluster(items: TimelineItem[]): { from: string; to: string } | null {
  const ts = items.map((i) => Date.parse(i.date)).filter((t) => !Number.isNaN(t)).sort((a, b) => a - b);
  if (ts.length < 3) return null;
  let best = { start: 0, end: 0 };
  let start = 0;
  for (let k = 1; k <= ts.length; k++) {
    if (k === ts.length || ts[k] - ts[k - 1] > 365 * DAY) {
      if (k - start > best.end - best.start + 1) best = { start, end: k - 1 };
      start = k;
    }
  }
  if (best.start === 0 && best.end === ts.length - 1) return null;
  // Only hide a few stray items (e.g. one slide dated 20 years later). If many items would be left
  // out — a long record spread over decades, typical of Synthea — open on the whole record instead.
  const excluded = ts.length - (best.end - best.start + 1);
  if (excluded > Math.max(2, Math.floor(ts.length * 0.03))) return null;
  const lo = ts[best.start];
  const hi = ts[best.end];
  const pad = Math.max(14 * DAY, (hi - lo) * 0.07);
  return { from: isoOf(lo - pad), to: isoOf(hi + pad) };
}

/** Keeps a wanted view inside the extent. Returns null when it is (almost) the whole extent. */
export function clampView(from: number, to: number, ext: View): View | null {
  const full = ext.max - ext.min;
  const span = Math.max(MIN_SPAN, Math.min(to - from, full));
  if (span >= full * 0.98) return null;
  const min = Math.min(Math.max(from, ext.min), ext.max - span);
  return { min, max: min + span };
}

const fmt = (ms: number, o: Intl.DateTimeFormatOptions) => new Date(ms).toLocaleDateString('en-US', { ...o, timeZone: 'UTC' });

export function rangeLabel(v: View): string {
  const days = (v.max - v.min) / DAY;
  if (days < 75) return `${fmt(v.min, { month: 'short', day: 'numeric', year: 'numeric' })} – ${fmt(v.max, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  return `${fmt(v.min, { month: 'short', year: 'numeric' })} – ${fmt(v.max, { month: 'short', year: 'numeric' })}`;
}

/** Ticks that adapt to the zoom level: years, months, weeks, days. */
export function adaptiveTicks(v: View): { t: number; label: string }[] {
  const days = (v.max - v.min) / DAY;
  const out: { t: number; label: string }[] = [];
  const d = new Date(v.min);
  d.setUTCHours(0, 0, 0, 0);
  if (days > 700) {
    const years = days / 365;
    const step = Math.max(1, Math.ceil(years / 8));
    d.setUTCMonth(0, 1);
    if (d.getTime() < v.min) d.setUTCFullYear(d.getUTCFullYear() + 1);
    while (d.getTime() <= v.max) {
      out.push({ t: d.getTime(), label: String(d.getUTCFullYear()) });
      d.setUTCFullYear(d.getUTCFullYear() + step);
    }
  } else if (days > 60) {
    const step = Math.max(1, Math.ceil(days / 30 / 8));
    d.setUTCDate(1);
    if (d.getTime() < v.min) d.setUTCMonth(d.getUTCMonth() + 1);
    while (d.getTime() <= v.max) {
      out.push({ t: d.getTime(), label: fmt(d.getTime(), d.getUTCMonth() === 0 ? { month: 'short', year: 'numeric' } : { month: 'short' }) });
      d.setUTCMonth(d.getUTCMonth() + step);
    }
  } else {
    const step = days > 21 ? 7 : Math.max(1, Math.ceil(days / 8));
    if (d.getTime() < v.min) d.setUTCDate(d.getUTCDate() + 1);
    while (d.getTime() <= v.max) {
      out.push({ t: d.getTime(), label: fmt(d.getTime(), { month: 'short', day: 'numeric' }) });
      d.setUTCDate(d.getUTCDate() + step);
    }
  }
  return out;
}
