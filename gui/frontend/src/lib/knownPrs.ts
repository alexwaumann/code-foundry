/**
 * The pull requests the GUI knows, as one list (docs/notes/known-pull-requests.md): every
 * read the GitHub caches hold (the viewer's dashboards, the project-wide lists, the
 * branch lists, the details) and every thread's linked pull requests, each pull request
 * once with its freshest read. Every picker reads it (stores/knownPrs.ts), so the `#` card,
 * a tag's tooltip and the Go to Pull Request page cannot disagree with each other. Pure.
 */
import type { PullRequestView } from "@/api/gh";

/** A pull request's key: "owner/repo#123", the slug lower case (stores/gh pullRequestKey's form). */
export function prKey(slug: string, number: number): string {
  return `${slug.toLowerCase()}#${String(number)}`;
}

/** A thread's link to a pull request: all a thread stores of it. */
export interface LinkedPrRef {
  slug: string;
  number: number;
  url: string;
}

/** One pull request the GUI knows. */
export interface KnownPr {
  /** prKey. */
  key: string;
  /** "owner/repo", lower case. */
  slug: string;
  number: number;
  /** The pull request on github.com (the read's, else the link's). */
  url: string;
  /**
   * Its freshest read; null for a linked pull request nothing has read (its title and
   * state unknown). A partial read (the poll's fingerprint: state, no title) only when no
   * complete one exists.
   */
  pr: PullRequestView | null;
  /** Some thread links it. */
  linked: boolean;
}

/**
 * The better of two reads of one pull request: a complete read over a partial one (the
 * title is what a picker matches and shows), then the later updatedAtMs; a tie or an
 * unknown time keeps `a` (sidebar/linkedPrTag `fresher`).
 */
export function betterRead(a: PullRequestView | null, b: PullRequestView | null): PullRequestView | null {
  if (a === null) return b;
  if (b === null) return a;
  if (a.partial !== b.partial) return a.partial ? b : a;
  return (b.updatedAtMs ?? -Infinity) > (a.updatedAtMs ?? -Infinity) ? b : a;
}

/** The best read of `key` (prKey) in the lists (betterRead); null when none has it. */
export function bestRead(lists: readonly (readonly PullRequestView[])[], key: string): PullRequestView | null {
  let best: PullRequestView | null = null;
  for (const list of lists) {
    for (const pr of list) {
      if (prKey(pr.repoSlug, pr.number) === key) best = betterRead(best, pr);
    }
  }
  return best;
}

/**
 * Every pull request in the reads and the links, each once: its best read (betterRead)
 * and whether a thread links it. A linked one no list has is still there, with no read.
 * In the order first seen (reads, then links); a picker ranks them itself.
 */
export function knownPullRequests(reads: readonly (readonly PullRequestView[])[], linked: readonly LinkedPrRef[]): KnownPr[] {
  const byKey = new Map<string, KnownPr>();
  for (const list of reads) {
    for (const pr of list) {
      if (pr.number <= 0 || pr.repoSlug === "") continue;
      const key = prKey(pr.repoSlug, pr.number);
      const cur = byKey.get(key);
      if (cur === undefined) {
        byKey.set(key, { key, slug: pr.repoSlug.toLowerCase(), number: pr.number, url: pr.url, pr, linked: false });
        continue;
      }
      const best = betterRead(cur.pr, pr);
      if (best !== cur.pr) byKey.set(key, { ...cur, url: best?.url || cur.url, pr: best });
    }
  }
  for (const l of linked) {
    if (l.number <= 0 || l.slug === "") continue;
    const key = prKey(l.slug, l.number);
    const cur = byKey.get(key);
    if (cur === undefined) byKey.set(key, { key, slug: l.slug.toLowerCase(), number: l.number, url: l.url, pr: null, linked: true });
    else if (!cur.linked) byKey.set(key, { ...cur, url: cur.url || l.url, linked: true });
  }
  return [...byKey.values()];
}

/** A known pull request's title; "" while none is read (a linked one nothing has read, a partial read). */
export const knownTitle = (k: KnownPr): string => k.pr?.title ?? "";
