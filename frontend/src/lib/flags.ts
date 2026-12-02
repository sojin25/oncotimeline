import type { PatientTimeline, ReadingFlag } from '@/types/api';

/** Flags for an item, or for the imaging/report item it is linked to. A missing `flags` (older recorded data) counts as none. */
export function flagsForItem(tl: PatientTimeline | null | undefined, itemId: string | null | undefined): ReadingFlag[] {
  if (!tl || !itemId) return [];
  const all = tl.flags ?? [];
  if (all.length === 0) return [];
  const ids = new Set<string>([itemId]);
  tl.items.find((i) => i.id === itemId)?.linkedIds.forEach((l) => ids.add(l));
  return all.filter((f) => ids.has(f.itemId));
}
