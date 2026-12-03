/**
 * The Go to Pull Request page's matching, order and row status (pr.goto;
 * docs/notes/palette-go-to-pull-request.md). Pure: the page
 * (components/palette/GotoPullRequest.tsx) reads the one list of known pull requests
 * (stores/knownPrs.ts) and ranks it here.
 *
 * One flat list of every pull request the GUI knows, in every repository. With nothing
 * typed: open ones first (the most recently updated first), then merged ones (the most
 * recently merged first), then closed ones and those whose state is unknown. Typed: the best
 * match first (the number exactly, the number's start, then the title as the `#` card's
 * prScore scores it), then open ones, then the most recently updated.
 */
import type { PullRequestView } from "@/api/gh";
import { authoredStatus } from "@/components/prs/authoredStatus";
import { PR_AGE, repoName } from "@/components/prs/format";
import { otherStatus } from "@/components/prs/pageModel";
import { formatAge } from "./duration";
import { nameMatch } from "./gotoThread";
import { knownTitle, type KnownPr } from "./knownPrs";
import { prScore } from "./tagCandidates";

/** A listed pull request with what of its title the query matched ([start, end) in the title, or none). */
export interface GotoPrHit {
  known: KnownPr;
  /** The matched run of the title, for emphasis; null when the number matched, or nothing typed. */
  match: readonly [number, number] | null;
}

/** The query the page matches: trimmed, an optional leading "#" left out ("#94" and "94" are the same). */
export function prGotoQuery(query: string): string {
  return query.trim().replace(/^#/, "").trim();
}

/** The order of states with nothing typed: open, merged, then closed and unknown. */
function stateRank(k: KnownPr): number {
  const s = k.pr?.state ?? null;
  if (s === "open") return 0;
  if (s === "merged") return 1;
  return 2;
}

const updated = (k: KnownPr): number => k.pr?.updatedAtMs ?? -Infinity;
/** When a merged pull request merged (else its last update): "recently merged" first. */
const merged = (k: KnownPr): number => k.pr?.mergedAtMs ?? updated(k);

/** Ties: the higher number, then the repository (a stable order across polls). */
const tie = (a: KnownPr, b: KnownPr): number => b.number - a.number || a.slug.localeCompare(b.slug);

/**
 * The page's list: every known pull request, or those the query matches, in the page's order
 * (the file comment). A pull request with no title yet (a linked one nothing has read) is
 * listed with nothing typed and matches by its number only.
 */
export function gotoPullRequests(known: Iterable<KnownPr>, query: string): GotoPrHit[] {
  const q = prGotoQuery(query);
  const all = [...known];
  if (q === "") {
    return all
      .sort((a, b) => {
        const ra = stateRank(a);
        const rb = stateRank(b);
        if (ra !== rb) return ra - rb;
        const at = ra === 1 ? merged(b) - merged(a) : updated(b) - updated(a);
        return (Number.isNaN(at) ? 0 : at) || tie(a, b);
      })
      .map((known) => ({ known, match: null }));
  }
  const scored: { k: KnownPr; score: number }[] = [];
  for (const k of all) {
    const score = prScore({ number: k.number, title: knownTitle(k) }, q);
    if (score > 0) scored.push({ k, score });
  }
  scored.sort((a, b) => {
    const at = updated(b.k) - updated(a.k);
    return b.score - a.score || Number(b.k.pr?.state === "open") - Number(a.k.pr?.state === "open") || (Number.isNaN(at) ? 0 : at) || tie(a.k, b.k);
  });
  // Scores 5 and 6 are the number's; below that the title matched.
  return scored.map(({ k, score }) => ({ known: k, match: score >= 5 ? null : nameMatch(knownTitle(k), q) }));
}

/** Who the viewer is and which pull requests ask for their review, for a row's status. */
export interface PrStatusViewer {
  /** The viewer's login; "" while unknown (then no pull request counts as theirs). */
  login: string;
  /** prKey (lib/knownPrs) of the pull requests the dashboard lists as asking for the viewer's review. */
  requested: ReadonlySet<string>;
}

/**
 * A row's short status, in the Pull Requests page's words: a merged one "Merged 2h ago"
 * (format.ts PR_AGE), a closed one "Closed"; an open one the viewer wrote, the "Your pull
 * requests" status (authoredStatus: "Ready to merge", "CI failing", "Changes requested",
 * "Draft", ...); one asking for the viewer's review "Review requested" (the page's "Needs
 * your review" row); anyone else's, the "Everything else open" status (otherStatus). Null
 * when it cannot be told honestly: nothing has read the pull request, or only the poll's
 * partial fingerprint has (no checks, no review, no merge state), or its state is unknown.
 */
export function prRowStatus(pr: PullRequestView | null, viewer: PrStatusViewer, key: string, now: number): string | null {
  if (pr === null || pr.partial) return null;
  switch (pr.state) {
    case "merged":
      return pr.mergedAtMs === null ? "Merged" : `Merged ${formatAge(pr.mergedAtMs, now, PR_AGE)}`;
    case "closed":
      return "Closed";
    case "open": {
      const mine = viewer.login !== "" && pr.author.toLowerCase() === viewer.login.toLowerCase();
      if (mine) return authoredStatus(pr).label;
      if (viewer.requested.has(key)) return "Review requested";
      return otherStatus(pr).label;
    }
    default:
      return null;
  }
}

/**
 * How each listed repository is named on its rows: its name ("code-foundry"), as the Pull
 * Requests page's narrow column names it (format.ts repoName), or the whole "owner/name"
 * when another listed repository has the same name.
 */
export function repoLabels(slugs: Iterable<string>): Map<string, string> {
  const unique = [...new Set(slugs)];
  const count = new Map<string, number>();
  for (const s of unique) count.set(repoName(s), (count.get(repoName(s)) ?? 0) + 1);
  return new Map(unique.map((s) => [s, (count.get(repoName(s)) ?? 0) > 1 ? s : repoName(s)]));
}

/**
 * What re-ranks the page, as one string: each pull request's key, title and state. Never
 * its update times alone: a poll moves those and would reorder the rows under the keys.
 */
export function rankShape(known: readonly KnownPr[]): string {
  return known
    .map((k) => `${k.key}\u0000${knownTitle(k)}\u0000${k.pr?.state ?? ""}`)
    .sort()
    .join("\n");
}
