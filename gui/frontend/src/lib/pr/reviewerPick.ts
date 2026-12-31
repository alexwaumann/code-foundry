/**
 * The Request a Review dialog's list (components/pr/RequestReviewDialog.tsx): who the user picked,
 * then who they may pick. With nothing typed, those who reviewed it before and those asked last
 * in the repository (stores/reviewerRecents.ts); with a name or login, the matches, GitHub's for
 * two characters or more (ListReviewerCandidates) after those it knows already; with `org/team`,
 * that team of the repository's owner, which GitHub's search does not find. Somebody asked
 * already is in the list, quiet and not to pick: GitHub has their request. The author is never
 * there: GitHub refuses to ask them. Pure.
 */
import type { PullRequestReviewerView, ReviewerCandidateView, ReviewerKindView } from "@/api/gh";
import { sameLogin } from "./review";
import { matchesReviewerSearch } from "./reviewerSearch";

export interface Reviewer {
  /** A user's login, or a team's "org/team". */
  login: string;
  kind: ReviewerKindView;
  /** "" when unknown, and for a team. */
  name: string;
}

export interface ReviewerRow {
  key: string;
  person: Reviewer;
  picked: boolean;
  /** A review request is pending: GitHub has it, so there is nothing to pick. */
  asked: boolean;
}

export interface ReviewerGroup {
  title: string;
  rows: ReviewerRow[];
}

/** A search starts at this many characters (the daemon asks GitHub then). */
export const REVIEWER_SEARCH_MIN = 2;

export const reviewerKey = (r: Pick<Reviewer, "kind" | "login">): string => `${r.kind}:${r.login.toLowerCase()}`;

/** What is typed, without the spaces round it and a leading @. */
export const reviewerTerm = (query: string): string => query.trim().replace(/^@/, "");

/** The query that goes to GitHub for what is typed: "" below REVIEWER_SEARCH_MIN characters and for a team. */
export function reviewerQuery(query: string): string {
  const term = reviewerTerm(query);
  return term.length < REVIEWER_SEARCH_MIN || term.includes("/") ? "" : term;
}

/**
 * A team typed as `org/slug`, lower case, when org is the repository's owner (GitHub asks only
 * the owner's teams); "" for anything else.
 */
export function teamLogin(repo: string, term: string): string {
  const [org = "", slug = "", ...rest] = term.split("/");
  const owner = repo.split("/")[0] ?? "";
  return org !== "" && rest.length === 0 && sameLogin(org, owner) && /^[a-z0-9][a-z0-9._-]{0,99}$/i.test(slug) ? term.toLowerCase() : "";
}

export interface ReviewerPickInput {
  repo: string;
  /** The pull request's author: never offered. */
  author: string;
  query: string;
  picked: readonly Reviewer[];
  /** The pull request's reviewers (its detail): who reviewed before, and whose request is pending. */
  reviewers: readonly PullRequestReviewerView[];
  /** The repository's recents, newest first. */
  recents: readonly Reviewer[];
  /** GitHub's answer for `query` (reviewerQuery); null while none is in for it. */
  found: { query: string; candidates: readonly ReviewerCandidateView[] } | null;
}

export interface ReviewerPick {
  groups: ReviewerGroup[];
  /** GitHub's answer for what is typed is not in yet. */
  searching: boolean;
  /** What the list says when it has nothing for what is typed; "" when it has rows or waits. */
  empty: string;
}

/** The dialog's groups for what is typed (ReviewerPickInput). */
export function reviewerPick({ repo, author, query, picked, reviewers, recents, found }: ReviewerPickInput): ReviewerPick {
  const term = reviewerTerm(query);
  const search = reviewerQuery(query);
  const results = found !== null && found.query === search ? found.candidates : null;
  const asked = new Set<string>();
  for (const r of reviewers) if (r.requested) asked.add(reviewerKey({ kind: r.isTeam ? "team" : "user", login: r.login }));
  for (const c of results ?? []) if (c.isRequested) asked.add(reviewerKey(c));
  const pickedKeys = new Set(picked.map(reviewerKey));

  const rows = new Map<string, ReviewerRow>();
  const add = (person: Reviewer) => {
    const key = reviewerKey(person);
    if (person.login === "" || pickedKeys.has(key) || (person.kind === "user" && sameLogin(person.login, author))) return;
    // The first mention stays where it is; a later one may give the name that it lacks.
    const was = rows.get(key)?.person;
    rows.set(key, { key, person: was ? { ...was, name: was.name || person.name } : person, picked: false, asked: asked.has(key) });
  };
  // Those the dialog knows of without asking GitHub: who reviewed it, then the recents.
  const known: Reviewer[] = [
    ...reviewers.filter((r) => !r.isBot).map((r): Reviewer => ({ login: r.login, kind: r.isTeam ? "team" : "user", name: "" })),
    ...recents,
  ];
  const team = term.includes("/") ? teamLogin(repo, term) : "";
  if (term === "") {
    for (const r of known) add(r);
  } else if (term.includes("/")) {
    if (team !== "") add({ login: team, kind: "team", name: "" });
  } else {
    for (const r of known) if (matchesReviewerSearch(r.login, r.name, term)) add(r);
    // GitHub lists every pending request with its matches: only those that match are listed here.
    for (const c of results ?? []) if (!c.isRequested || matchesReviewerSearch(c.login, c.name, term)) add({ login: c.login, kind: c.kind, name: c.name });
  }

  const groups: ReviewerGroup[] = [];
  if (picked.length > 0) groups.push({ title: "Picked", rows: picked.map((person) => ({ key: reviewerKey(person), person, picked: true, asked: false })) });
  const offered = [...rows.values()];
  if (offered.length > 0) groups.push({ title: term === "" ? "Suggested" : `Matches “${term}”`, rows: offered });
  const searching = search !== "" && results === null;
  const empty =
    offered.length > 0 || searching || term === ""
      ? ""
      : term.includes("/") && team === ""
        ? `Enter a team as ${repo.split("/")[0] ?? "org"}/team.`
        : `Nobody matches “${term}”.`;
  return { groups, searching, empty };
}

/** The highlight's keys, in the order the rows are drawn. */
export const reviewerKeys = (groups: readonly ReviewerGroup[]): string[] => groups.flatMap((g) => g.rows.map((r) => r.key));

/** Two letters for a person without a picture: the first of the first two words of the name, else of the login. */
export function reviewerInitials(r: Reviewer): string {
  const words = (r.name || r.login).split(/[\s._-]+/u).filter((w) => w !== "");
  const letters = words.length >= 2 ? (words[0]?.[0] ?? "") + (words[1]?.[0] ?? "") : (words[0] ?? "").slice(0, 2);
  return letters.toUpperCase();
}

/** The main button's words for n people. */
export const requestLabel = (n: number): string => (n === 1 ? "Request 1 review" : n === 0 ? "Request reviews" : `Request ${String(n)} reviews`);
