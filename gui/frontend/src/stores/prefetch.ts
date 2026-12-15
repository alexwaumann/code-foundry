/**
 * The limits of every read ahead of need in this window: the app's own pull request rows
 * (prPrefetch.ts) and what pages ask for (components/plugin/pagePrefetches.ts). A prefetch may
 * cost a request out of a budget that the app's other reads share, and nobody waits for it, so
 * it stays small: it starts after a dwell, and one past the limits is dropped, never queued.
 * The read that needs the value works without it.
 */

/** How long a row is rested on before it counts. */
export const PREFETCH_DWELL_MS = 150;
/** Prefetches at a time, of everything together. */
export const PREFETCH_MAX_CONCURRENT = 2;
/** Prefetches of one kind started in any PREFETCH_WINDOW_MS: a slow sweep still dwells on every row. */
export const PREFETCH_MAX_PER_WINDOW = 8;
export const PREFETCH_WINDOW_MS = 60_000;
/** How long a failed prefetch stops its kind: what failed one will fail the next. */
export const PREFETCH_BACKOFF_MS = 60_000;
/** How long the same is not asked for again. The daemon keeps an answer for as long (prefetchKept). */
export const PREFETCH_KEPT_MS = 30_000;

interface Kind {
  started: { key: string; at: number }[];
  backoffUntil: number;
}

let running = 0;
const kinds = new Map<string, Kind>();

/** Runs after the dwell, unless what it returns is called first. */
export function afterDwell(run: () => void): () => void {
  const timer = setTimeout(run, PREFETCH_DWELL_MS);
  return () => { clearTimeout(timer); };
}

export function prefetchBackedOff(kind: string): boolean {
  return Date.now() < (kinds.get(kind)?.backoffUntil ?? 0);
}

/** Reads key now if the limits allow it. `kind` is the page operation it reads, `read` rejects if it failed. */
export function startPrefetch(kind: string, key: string, read: () => Promise<unknown>): void {
  const now = Date.now();
  const of = kinds.get(kind) ?? { started: [], backoffUntil: 0 };
  kinds.set(kind, of);
  of.started = of.started.filter(({ at }) => now - at < PREFETCH_WINDOW_MS);
  if (running >= PREFETCH_MAX_CONCURRENT || now < of.backoffUntil || of.started.length >= PREFETCH_MAX_PER_WINDOW ||
    of.started.some(s => s.key === key && now - s.at < PREFETCH_KEPT_MS)) return;
  of.started.push({ key, at: now });
  running++;
  void read().catch(() => { of.backoffUntil = Date.now() + PREFETCH_BACKOFF_MS; }).finally(() => { running--; });
}

/** Tests: forgets the counts and the backoff. */
export function resetPrefetch(): void {
  running = 0;
  kinds.clear();
}
