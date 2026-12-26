import type { PullRequest, PullRequestReviewer } from "@cf/view";
import type { Detail, Standing, Written } from "./data.js";

/** Why the texts of a pull request (description, labels, commits, conversations) are not there. */
export interface Missing { error: string; code?: string }

/** One of the two parts a page asks for, as useResource gives it. */
interface Part<T> { data?: T; error?: string; code?: string; loading: boolean }

/** What a page has in place of texts it could not get: none, and lists that say there are more. */
const none: Written = {
  body: "", labels: { items: [], more: true }, comments: { items: [], more: true },
  reviewThreads: { items: [], more: true }, commit: { commits: { items: [] } },
};

/**
 * The two parts of a pull request as one. Without the texts the detail is undefined while they
 * are on their way. When they failed it has the rest with empty texts, and `missing` says why:
 * the rest is worth showing, and what needs the texts is not to be offered. `error` and `code` are the rest's.
 */
export function detailState(now: Part<Standing>, texts: Part<Written>) {
  const missing: Missing | undefined = !texts.data && texts.error ? { error: texts.error, code: texts.code } : undefined;
  const written = texts.data ?? (missing && none);
  const detail: Detail | undefined = now.data && written && {
    ...now.data, ...written,
    commit: { ...now.data.commit, ...written.commit, commits: { ...now.data.commit.commits, ...written.commit.commits } },
  };
  return { detail, error: now.error, code: now.code, loading: now.loading || !!now.data && !written, missing };
}

/** What to say about texts that are missing. */
export function missingText(missing: Missing) {
  return missing.code === "too-large" ?
    "The description and conversations are too large to show here. Open the pull request on GitHub to read them." :
    "Couldn’t load the description and conversations: " + missing.error;
}

/**
 * A pull request's row as a detail with everything else empty, for the header and the readiness
 * box while the detail is on its way, as the original's seed (lib/pr/seed.ts). It grants nothing,
 * so no action is drawn from it, and its merge state is unknown: the verdict waits for the detail.
 */
export function seedDetail(pr: PullRequest): Detail {
  const reviewed = new Set(pr.review.latest.items.map(r => r.author?.login.toLowerCase()));
  const requested = new Set(pr.review.requested.items.map(r => r.login.toLowerCase()));
  const reviewers: PullRequestReviewer[] = [
    ...pr.review.requested.items.filter(r => !reviewed.has(r.login.toLowerCase())).map(r => ({ kind: r.kind, login: r.login, requested: true, stale: false })),
    ...pr.review.latest.items.flatMap(r => r.author ? [{
      kind: "user" as const, login: r.author.login, ...(r.state && { state: r.state }), requested: requested.has(r.author.login.toLowerCase()),
      stale: !!r.commitSha && !!pr.head.sha && r.commitSha !== pr.head.sha,
    }] : []),
  ];
  const checks = pr.checks ?? { total: 0, passed: 0, failed: 0, pending: 0, skipped: 0 };
  return {
    pullRequest: pr, body: "", labels: { items: [], more: false },
    commit: {
      sha: pr.head.sha ?? "", current: true, checks: { ...checks, items: [], more: false },
      commits: { items: [], more: false, total: 0 }, additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles,
      ...(pr.mergeable && { mergeable: pr.mergeable }), ...(pr.mergeStatus && { mergeStatus: pr.mergeStatus }),
    },
    reviewers: { items: reviewers, more: pr.review.requested.more || pr.review.latest.more },
    comments: { items: [], more: false }, reviewThreads: { items: [], more: false },
    viewer: { canUpdate: false, canClose: false, canReopen: false },
    merging: { methods: [], autoMerge: { allowed: false, enabled: false }, unknown: true },
    refreshing: false,
  };
}
