/**
 * What the composer offers to tag besides skills and files: other threads and artifacts under `@`
 * (a "Threads" group above "Files", "Artifacts" after them) and pull requests after `#`. They come
 * from the thread list (stores/threads.ts), the artifacts (stores/artifacts.ts) and the pull
 * requests the GUI knows (lib/knownPrs.ts, the one list every picker reads). Pure: matching,
 * ranking, caps and rows.
 */
import type { ArtifactView } from "@/api/artifacts";
import type { PullRequestView } from "@/api/gh";
import type { ThreadView } from "@/api/threads";
import type { CompletionGroup, CompletionItem } from "./completion";
import { knownTitle, type KnownPr } from "./knownPrs";
import { namedTagLabel } from "./namedTags";
import { threadLabel } from "./prompt";
import { isSnoozed } from "./snooze";

/** At most this many threads above the files. */
export const THREAD_ROWS = 3;
/** At most this many pull requests in the `#` card. */
export const PR_ROWS = 5;

/** The words of a text, lower case, for word-prefix matches. */
function words(s: string): string[] {
  return s.toLowerCase().split(/[^\p{L}\p{N}]+/u);
}

/**
 * How well a thread's name matches what was typed after "@" (case-insensitive): 5 the
 * name, 4 a prefix of it, 3 a prefix of one of its words, 2 inside it, 0 no match. An
 * empty query matches everything (1).
 */
export function threadScore(name: string, query: string): number {
  const q = query.toLowerCase();
  if (q === "") return 1;
  const n = name.toLowerCase();
  if (n === q) return 5;
  if (n.startsWith(q)) return 4;
  if (words(n).some((w) => w.startsWith(q))) return 3;
  return n.includes(q) ? 2 : 0;
}

export type ThreadCandidate = Pick<ThreadView, "id" | "name" | "archivedAtMs" | "snoozedUntilMs" | "lastActivityAtMs" | "createdAtMs"> & Partial<Pick<ThreadView, "savedAtMs">>;

/**
 * The threads a `@` query offers: active ones only (not archived, not snoozed), never the
 * thread being written in, matching by name; best match first, then the most recently
 * active; at most `cap`.
 */
export function threadCandidates<T extends ThreadCandidate>(threads: Iterable<T>, query: string, currentId: string, cap = THREAD_ROWS): T[] {
  const hits: { t: T; score: number; at: number }[] = [];
  for (const t of threads) {
    if (t.id === currentId || t.archivedAtMs !== null || isSnoozed(t)) continue;
    const score = threadScore(t.name || t.id, query);
    if (score > 0) hits.push({ t, score, at: t.lastActivityAtMs ?? t.createdAtMs ?? 0 });
  }
  hits.sort((a, b) => b.score - a.score || b.at - a.at || a.t.id.localeCompare(b.t.id));
  return hits.slice(0, cap).map((h) => h.t);
}

/** A thread row: its name, then its project and what it is doing, muted. */
export interface ThreadRow {
  id: string;
  name: string;
  /** "code-foundry · Working". */
  detail: string;
}

export function threadItems(rows: readonly ThreadRow[]): CompletionItem[] {
  return rows.map((r) => {
    const name = threadLabel(r.name, r.id);
    return { key: `thread:${r.id}`, label: name, detail: r.detail, tag: { tagKind: "thread", id: r.id, name } };
  });
}

/** At most this many artifacts under `@`. */
export const ARTIFACT_ROWS = 3;

/**
 * Whether thread may not know of a (the daemon's artifact.Private): no one saved it, and only
 * resident threads (Ember's chat) link it, not this one. The daemon refuses such a tag anyway.
 */
export function artifactKeptFrom(a: Pick<ArtifactView, "saved" | "threadIds">, thread: string, residents: ReadonlySet<string>): boolean {
  return !a.saved && a.threadIds.length > 0 && a.threadIds.every((t) => residents.has(t)) && !a.threadIds.includes(thread);
}

/**
 * The artifacts a `@` query offers: those the thread may know of (artifactKeptFrom), matching by
 * title as threads match by name; best match first, then the latest changed; at most `cap`.
 */
export function artifactCandidates(artifacts: readonly ArtifactView[], query: string, currentId: string, residents: ReadonlySet<string>, cap = ARTIFACT_ROWS): ArtifactView[] {
  return artifacts
    .flatMap((a) => {
      const score = artifactKeptFrom(a, currentId, residents) ? 0 : threadScore(a.title || a.id, query);
      return score > 0 ? [{ a, score }] : [];
    })
    .sort((x, y) => y.score - x.score || y.a.updatedAtMs - x.a.updatedAtMs || x.a.id.localeCompare(y.a.id))
    .slice(0, cap)
    .map((h) => h.a);
}

const ARTIFACT_KIND = { page: "Page", document: "Document", images: "Images" } as const;

export function artifactItems(artifacts: readonly ArtifactView[]): CompletionItem[] {
  return artifacts.map((a) => {
    const name = namedTagLabel(a.title, a.id);
    return { key: `artifact:${a.id}`, label: name, detail: ARTIFACT_KIND[a.kind], tag: { tagKind: "artifact", id: a.id, name } };
  });
}

/** A thread match at least this good (a word of its name starts with the query) is listed above the files. */
export const THREAD_STRONG_MATCH = 3;

/**
 * The `@` card's groups: the threads (`rows`, best first) in a "Threads" group and the
 * file search's groups, which get a "Files" heading once threads are listed (several
 * projects keep their project headings). Threads lead for an empty query, with no file rows,
 * or when the best one matches at least at a word start (`@res` → "Fix resize race" above
 * resize.md); a thread whose name merely contains the query goes below the files, so
 * `@read` + Enter picks README.md, not "Write thread docs". The artifacts (`artifacts`, best
 * first) come last, in an "Artifacts" group.
 */
export function mentionGroups(rows: readonly ThreadRow[], query: string, fileGroups: readonly CompletionGroup[], artifacts: readonly ArtifactView[] = []): CompletionGroup[] {
  const after: CompletionGroup[] = artifacts.length === 0 ? [] : [{ key: "\u0002artifacts", heading: { kind: "label", text: "Artifacts" }, items: artifactItems(artifacts) }];
  if (rows.length === 0 && after.length === 0) return [...fileGroups];
  const files = fileGroups.map((g) => (g.heading ? g : { ...g, heading: { kind: "label" as const, text: "Files" } }));
  if (rows.length === 0) return [...files, ...after];
  const threads: CompletionGroup = { key: "\u0001threads", heading: { kind: "label", text: "Threads" }, items: threadItems(rows) };
  const best = rows[0];
  const threadsLead = query === "" || !fileGroups.some((g) => g.items.length > 0) || (best !== undefined && threadScore(best.name || best.id, query) >= THREAD_STRONG_MATCH);
  return threadsLead ? [threads, ...files, ...after] : [...files, threads, ...after];
}

// ---- pull requests ---------------------------------------------------------------------

/**
 * How well a pull request matches what was typed after "#" (case-insensitive): digits
 * match the number (6 exactly, 5 as its start); text matches the title (4 its start, 3 a
 * word's start, 2 inside it); 0 no match.
 */
export function prScore(pr: Pick<PullRequestView, "number" | "title">, query: string): number {
  const q = query.toLowerCase();
  if (q === "") return 0;
  if (/^\d+$/.test(q)) {
    const n = String(pr.number);
    if (n === q) return 6;
    if (n.startsWith(q)) return 5;
  }
  const title = pr.title.toLowerCase();
  if (title.startsWith(q)) return 4;
  if (words(title).some((w) => w.startsWith(q))) return 3;
  return title.includes(q) ? 2 : 0;
}

/** The repository order of a candidate: the draft's own repositories first. */
const ownFirst = (k: KnownPr, own: ReadonlySet<string>): number => (own.has(k.slug) ? 1 : 0);

/**
 * The known pull requests (lib/knownPrs.ts) a `#` query matches, in every repository: best
 * match first; among equal matches the draft's own repositories (`own`, "owner/repo" any
 * case), then open ones, then the most recently updated, then the highest number; at most
 * `cap`. One nothing has read (a linked pull request with no title yet) matches by number.
 */
export function prCandidates(pool: readonly KnownPr[], query: string, own: readonly string[] = [], cap = PR_ROWS): KnownPr[] {
  const mine = new Set(own.map((s) => s.toLowerCase()));
  return pool
    .map((k) => ({ k, score: prScore({ number: k.number, title: knownTitle(k) }, query) }))
    .filter((h) => h.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        ownFirst(b.k, mine) - ownFirst(a.k, mine) ||
        Number(b.k.pr?.state === "open") - Number(a.k.pr?.state === "open") ||
        (b.k.pr?.updatedAtMs ?? 0) - (a.k.pr?.updatedAtMs ?? 0) ||
        b.k.number - a.k.number ||
        a.k.slug.localeCompare(b.k.slug),
    )
    .slice(0, cap)
    .map((h) => h.k);
}

/**
 * The `#` card's rows: #N, the title muted with the typed text emphasized, and when the
 * rows span more than one repository the repository as the hint. A row with no title yet
 * (nothing has read it) shows its repository there instead. A pick inserts a pull request tag.
 */
export function prItems(rows: readonly KnownPr[], query: string): CompletionItem[] {
  const q = query.toLowerCase();
  const multiRepo = new Set(rows.map((k) => k.slug)).size > 1;
  return rows.map((k) => {
    const title = knownTitle(k);
    const lower = title.toLowerCase();
    // A title whose lower case is longer ("İ") would shift the offsets: no emphasis then.
    const at = q === "" || lower.length !== title.length ? -1 : lower.indexOf(q);
    return {
      key: k.key,
      label: `#${String(k.number)}`,
      ...(multiRepo ? { hint: k.slug } : {}),
      detail: title === "" && !multiRepo ? k.slug : title,
      ...(at >= 0 ? { emphasis: [[at, at + q.length] as const] } : {}),
      tag: { tagKind: "pr", slug: k.slug, number: k.number },
    };
  });
}

/**
 * Whether Enter on the `#` card picks this row without the arrow keys: only when the
 * typed number is its pull request's (typing #187 picks #187; typing #18 with #187 listed
 * sends as typed).
 */
export function prEnterPicks(item: CompletionItem, query: string): boolean {
  return typeof item.tag !== "string" && item.tag.tagKind === "pr" && /^[1-9]\d*$/.test(query) && item.tag.number === Number(query);
}
