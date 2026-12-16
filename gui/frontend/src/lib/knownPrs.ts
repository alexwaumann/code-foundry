/**
 * The pull requests the GUI knows, as one list: every one the window has a copy of
 * (stores/pullRequests.ts) and every thread's linked pull requests, each once. Every picker
 * reads it (stores/knownPrs.ts), so the `#` card, a tag's tooltip and the Go to Pull Request
 * page cannot disagree with each other. Pure.
 */
import type { PullRequestView } from "@/api/gh";

/** A pull request's key: "owner/repo#123", the slug lower case (stores/pullRequests pullRequestKey). */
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
  /** The pull request on github.com (its copy's, else the link's). */
  url: string;
  /**
   * The window's copy; null for a linked pull request nothing has read (its title and state
   * unknown). A partial one (the poll's fingerprint: state, no title) when that is all the
   * daemon has.
   */
  pr: PullRequestView | null;
  /** Some thread links it. */
  linked: boolean;
}

/**
 * The pull requests the window has and the links, each once: its copy and whether a thread
 * links it. A linked one that nothing has read is still there, without one. A picker ranks
 * them itself.
 */
export function knownPullRequests(read: readonly PullRequestView[], linked: readonly LinkedPrRef[]): KnownPr[] {
  const byKey = new Map<string, KnownPr>();
  for (const pr of read) {
    const key = prKey(pr.repoSlug, pr.number);
    if (pr.number > 0 && pr.repoSlug !== "") byKey.set(key, { key, slug: pr.repoSlug.toLowerCase(), number: pr.number, url: pr.url, pr, linked: false });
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
