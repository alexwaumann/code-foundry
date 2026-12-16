import type { PullRequestReviewer, ReviewerCandidate } from "@cf/view";
import type { Detail } from "./data.js";

export const verdicts = {
  comment: { label: "Comment", done: "Review posted", mine: "You commented" },
  approve: { label: "Approve", done: "Approved", mine: "You approved" },
  "request-changes": { label: "Request changes", done: "Changes requested", mine: "You requested changes" },
};
export type Verdict = keyof typeof verdicts;
export interface ReviewDraft {
  body: string;
  verdict: Verdict;
  head: string;
  login: string;
}

function same(a: string, b: string) {
  return !!a && a.toLowerCase() === b.toLowerCase();
}

export function reviewAccess(d: Detail, login: string) {
  const pr = d.pullRequest!;
  const own = same(login, pr.author);
  const me = d.reviewers.find(r => !r.isTeam && same(login, r.login));
  const mine: Verdict | null = me?.state === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? "approve" :
    me?.state === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? "request-changes" :
    me?.state === "PULL_REQUEST_REVIEW_STATE_COMMENTED" ? "comment" : null;
  const open = pr.state === "PULL_REQUEST_STATE_OPEN";
  return {
    mine, own, requested: !!me?.requested,
    review: open && (d.viewerCanUpdate || !!me?.requested),
    request: open && d.viewerCanUpdate,
    choose(draft?: Verdict): Verdict {
      return own ? "comment" : draft ?? mine ?? "approve";
    },
  };
}

export const bodyLimit = 65536;
export function bodyStatus(text: string, verdict: Verdict) {
  const body = text.trim();
  const length = Array.from(body).length;
  const problem = length > bodyLimit ? "Remove " + (length - bodyLimit).toLocaleString() + " characters" :
    body || verdict === "approve" ? "" :
    verdict === "request-changes" ? "Explain what needs to change" : "Write a comment";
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
    if (r.kind === "REVIEWER_KIND_UNSPECIFIED") continue;
    const person: Reviewer = { login: r.login, name: r.name, kind: r.kind === "REVIEWER_KIND_TEAM" ? "team" : "user" };
    add(person, r.isRequested, "Request");
  }
  if (team) add({ login: team, kind: "team" }, false, "Request");
  if (!term) {
    for (const r of existing) {
      if (!r.isBot) add({ login: r.login, kind: r.isTeam ? "team" : "user" }, r.requested, "Re-request");
    }
    for (const r of recents) add(r, false, "Recent");
  }
  const list = [...rows.values()].sort((a, b) => Number(b.label === "Recent") - Number(a.label === "Recent"));
  return [list.filter(r => !r.requested), list.filter(r => r.requested)] as const;
}
