/**
 * The Go to Thread page's matching and order (thread.goto; docs/notes/palette-go-to-thread.md).
 * Pure: the page (components/palette/GotoThread.tsx) gathers the candidates from the stores.
 *
 * One flat list of every thread that is not archived. Snoozed threads always come after the
 * rest; then the best match; then the threads in the current space; then the most recently
 * active. A query of digits (optionally after "#") finds the threads linked to pull requests
 * with that number instead of matching names.
 */
import { threadScore } from "./tagCandidates";

/** What the page knows of a thread when it ranks. */
export interface GotoThreadCandidate {
  id: string;
  /** The thread's name; "" while unnamed (the id stands in). */
  name: string;
  /** Where it runs, as the sidebar names it: the project, the workspace set's label, or "No project". */
  place: string;
  archived: boolean;
  snoozed: boolean;
  /** In the window's current space. */
  inCurrentSpace: boolean;
  /** Last activity (else creation), epoch ms; 0 when unknown. */
  activityMs: number;
  /** The numbers of its linked pull requests. */
  prNumbers: readonly number[];
}

/** A listed thread with what of its name the query matched ([start, end) in name, or none). */
export interface GotoThreadHit {
  candidate: GotoThreadCandidate;
  /** The matched run of the shown name (the id while unnamed), for emphasis; null when none. */
  match: readonly [number, number] | null;
}

/** The pull request number a query asks for (its digits, with or without a leading #), or null for a text query. */
export function prQuery(query: string): string | null {
  const m = /^#?(\d+)$/.exec(query.trim());
  return m?.[1] ?? null;
}

/** The words' start offsets in a text (lower case letters and digits; as threadScore splits). */
function wordStarts(lower: string): number[] {
  const starts: number[] = [];
  const re = /[\p{L}\p{N}]+/gu;
  for (let m = re.exec(lower); m !== null; m = re.exec(lower)) starts.push(m.index);
  return starts;
}

/**
 * Where a name shows its match: the prefix (an exact or prefix match), the first word that
 * starts with the query, else the first occurrence; null when the query is not in the name.
 */
export function nameMatch(name: string, query: string): readonly [number, number] | null {
  const q = query.trim().toLowerCase();
  if (q === "") return null;
  const n = name.toLowerCase();
  if (n.startsWith(q)) return [0, q.length];
  const word = wordStarts(n).find((i) => n.startsWith(q, i));
  if (word !== undefined) return [word, word + q.length];
  const at = n.indexOf(q);
  return at < 0 ? null : [at, at + q.length];
}

/**
 * How well a thread matches: the name as threadScore scores it (5 exact, 4 prefix, 3 word
 * prefix, 2 inside), 1 when only the place matches, 0 when nothing does. A pull request
 * query scores 2 for a linked pull request with exactly that number, 1 for one that starts
 * with it. An empty query matches every thread (1).
 */
export function gotoScore(c: GotoThreadCandidate, query: string): number {
  const q = query.trim();
  if (q === "") return 1;
  const pr = prQuery(q);
  if (pr !== null) {
    const nums = c.prNumbers.map(String);
    if (nums.includes(pr)) return 2;
    return nums.some((n) => n.startsWith(pr)) ? 1 : 0;
  }
  const name = threadScore(c.name || c.id, q);
  if (name > 0) return name;
  return threadScore(c.place, q) > 0 ? 1 : 0;
}

/**
 * The page's list: the threads that are not archived and match, snoozed ones last, then by
 * score, the current space's first, the most recently active first, then by id.
 */
export function gotoThreads(candidates: Iterable<GotoThreadCandidate>, query: string): GotoThreadHit[] {
  const pr = prQuery(query) !== null;
  const scored: { c: GotoThreadCandidate; score: number }[] = [];
  for (const c of candidates) {
    if (c.archived) continue;
    const score = gotoScore(c, query);
    if (score > 0) scored.push({ c, score });
  }
  scored.sort(
    (a, b) =>
      Number(a.c.snoozed) - Number(b.c.snoozed) ||
      b.score - a.score ||
      Number(b.c.inCurrentSpace) - Number(a.c.inCurrentSpace) ||
      b.c.activityMs - a.c.activityMs ||
      a.c.id.localeCompare(b.c.id),
  );
  return scored.map(({ c }) => ({ candidate: c, match: pr ? null : nameMatch(c.name || c.id, query) }));
}
