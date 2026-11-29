/**
 * Which sources a collection reads. A fresh source — tried less than
 * `freshForMs` ago, successfully or not — is skipped by every collection, so
 * no run hits a site again soon after another. A batch takes the sources
 * left alone the longest, never-collected ones first.
 */
export const freshForMs = 40 * 60_000;

export interface CollectionPlan<T> {
  /** Sources to read now, the longest-unread first. */
  due: T[];
  /** Fresh sources left out. */
  fresh: number;
  /** Stale sources beyond the batch; the next batch takes them. */
  waiting: number;
}

export function planCollection<T extends { id: string }>(
  sources: T[],
  lastCollectedAt: (sourceId: string) => string | undefined,
  { now = new Date(), batch }: { now?: Date; batch?: number } = {},
): CollectionPlan<T> {
  const lastTry = (source: T) => {
    const at = Date.parse(lastCollectedAt(source.id) ?? "");
    return Number.isNaN(at) ? -Infinity : at;
  };
  const stale = sources.filter((source) => now.getTime() - lastTry(source) >= freshForMs).sort((a, b) => lastTry(a) - lastTry(b));
  const due = batch === undefined ? stale : stale.slice(0, batch);
  return { due, fresh: sources.length - stale.length, waiting: stale.length - due.length };
}
