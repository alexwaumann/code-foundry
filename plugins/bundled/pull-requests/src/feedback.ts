import type { PageResult, PullRequestReviewer, ReviewerCandidate } from "@cf/view";
import type { Detail } from "./data.js";

/**
 * The text and verdict of a review that an earlier version of the page kept in its draft
 * ("review": a send that failed), for the app's review dialog; nothing for none, or no text.
 */
export function handedReview(kept: unknown): { body?: string; verdict?: Verdict } {
  if (typeof kept !== "object" || kept === null) return {};
  const { body, verdict } = kept as Record<string, unknown>;
  if (typeof body !== "string" || !body.trim()) return {};
  return { body, ...(typeof verdict === "string" && Object.hasOwn(verdicts, verdict) && { verdict: verdict as Verdict }) };
}

/** What the Review button says of the user's own review. */
export const verdicts = {
  comment: { mine: "You commented" },
  approve: { mine: "You approved" },
  "request-changes": { mine: "You requested changes" },
};
export type Verdict = keyof typeof verdicts;
/** A comment the user has not posted yet, and whose it is. */
export interface CommentDraft {
  body: string;
  login: string;
}

function same(a: string, b: string) {
  return !!a && a.toLowerCase() === b.toLowerCase();
}

export function reviewAccess(d: Detail, login: string) {
  const pr = d.pullRequest;
  const own = same(login, pr.author?.login ?? "");
  const me = d.reviewers.items.find(r => r.kind === "user" && same(login, r.login));
  const mine: Verdict | null = me?.state === "approved" ? "approve" :
    me?.state === "changes-requested" ? "request-changes" :
    me?.state === "commented" ? "comment" : null;
  const open = pr.state === "open";
  // The app says whether it asks for the user's review, by name or through a team.
  const reason = pr.needs.find(n => n.kind === "review")?.reason ?? "";
  const requested = reason === "requested" || reason === "team";
  return {
    mine, own, requested,
    /** Why the app says that the user should review it again; "" when it does not. */
    again: reason === "new-commits" || reason === "dismissed" ? reason : "" as const,
    review: open && (d.viewer.canUpdate || requested),
    request: open && d.viewer.canUpdate,
  };
}

/** The user said no, or the page took its question back. Neither is an error. */
export const ended = (r: PageResult<unknown>) => !r.ok && (r.code === "declined" || r.code === "cancelled");

/** A call with ask that ended with its dialog still the user's, or the work they started there going on. */
export const askEnded = (r: PageResult<unknown>) => ended(r) || (!r.ok && (r.code === "timeout" || r.code === "running"));

export const bodyLimit = 65536;
/** A comment's text as it is posted, and what keeps it from being posted. */
export function bodyStatus(text: string) {
  const body = text.trim();
  const length = Array.from(body).length;
  const problem = length > bodyLimit ? "Remove " + (length - bodyLimit).toLocaleString() + " characters" : body ? "" : "Write a comment";
  return { body, length, problem };
}

export type Reviewer = { login: string; kind: "user" | "team"; name?: string };
export function reviewerKey(r: Reviewer) {
  return r.kind + ":" + r.login.toLowerCase();
}

export function rememberReviewer(recents: Reviewer[], r: Reviewer) {
  return [r, ...recents.filter(item => reviewerKey(item) !== reviewerKey(r))].slice(0, 8);
}

// GitHub searches repository users. A team is addressed directly by
// org/slug, and belongs to the repository owner.
export function teamLogin(repo: string, term: string) {
  const [org, slug, ...rest] = term.split("/");
  return org && slug && !rest.length && same(org, repo.split("/")[0] ?? "") &&
    /^[a-z0-9][a-z0-9._-]{0,99}$/i.test(slug) ? term.toLowerCase() : "";
}

// The service includes pending requests even when they do not match the
// query. Keep those in a separate group. A team and user may share a slug.
export function reviewers(
  author: string, existing: PullRequestReviewer[], candidates: ReviewerCandidate[], recents: readonly Reviewer[],
  term: string, team: string,
) {
  const rows = new Map<string, { person: Reviewer; requested: boolean; label: string }>();
  function add(person: Reviewer, pending: boolean, label: string) {
    if (!person.login || (person.kind === "user" && same(author, person.login))) return;
    const key = reviewerKey(person);
    const previous = rows.get(key);
    if (!previous || (!previous.requested && (pending || label === "Re-request" || (label === "Recent" && previous.label === "Request")))) {
      rows.set(key, { person: { ...previous?.person, ...person }, requested: pending, label: pending ? "Requested" : label });
    }
  }
  for (const r of candidates) {
    const person: Reviewer = { login: r.login, name: r.name, kind: r.kind };
    add(person, r.requested, "Request");
  }
  if (team) add({ login: team, kind: "team" }, false, "Request");
  if (!term) {
    for (const r of existing) {
      if (!r.bot) add({ login: r.login, kind: r.kind }, r.requested, "Re-request");
    }
    for (const r of recents) add(r, false, "Recent");
  }
  const list = [...rows.values()].sort((a, b) => Number(b.label === "Recent") - Number(a.label === "Recent"));
  return [list.filter(r => !r.requested), list.filter(r => r.requested)] as const;
}
