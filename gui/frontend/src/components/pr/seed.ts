/**
 * What the window's copy of a pull request (stores/pullRequests.ts) can say about a pull request
 * while its detail is on its way, as pure data. The header needs nothing the row lacks; the
 * readiness box shows only what the detail would say too. The verdict stays out: it hangs on
 * write access, auto-merge and the conversations, none of them in a row, so a seeded box never
 * says Ready to merge. So do the buttons: every action waits for the detail.
 */
import type { PullRequestDetailView, PullRequestReviewerView, PullRequestView, ReviewStateView } from "@/api/gh";
import { readiness, type Readiness, type ReadinessRow, type RowId } from "./readiness";

const REVIEW_STATES: readonly ReviewStateView[] = ["pending", "commented", "approved", "changes_requested", "dismissed"];

const reviewState = (s: string): ReviewStateView => REVIEW_STATES.find((r) => r === s) ?? "";

/** The reviewers the detail would list, from the row's latest reviews and pending requests (avatars aside). */
function seedReviewers(pr: PullRequestView): PullRequestReviewerView[] {
  const person = { isTeam: false, isBot: false, avatarUrl: "" };
  const requested = new Set(pr.reviewRequests.map((l) => l.toLowerCase()));
  const reviewed = new Set(pr.latestReviews.map((r) => r.author.toLowerCase()));
  return [
    ...pr.reviewRequests.filter((l) => !reviewed.has(l.toLowerCase())).map((login) => ({ ...person, login, isTeam: login.includes("/"), state: "" as const, submittedAtMs: null, requested: true, stale: false })),
    ...pr.latestReviews.map((r) => ({ ...person, login: r.author, state: reviewState(r.state), submittedAtMs: r.submittedAtMs, requested: requested.has(r.author.toLowerCase()), stale: pr.headSha !== "" && r.commitSha !== pr.headSha })),
  ];
}

/**
 * A row as a detail with everything else empty, for the header and seedReadiness only. It
 * grants nothing: viewerCanUpdate, viewerCanClose and viewerCanReopen are false, and no action
 * is ever drawn from it.
 */
export function seedDetail(pr: PullRequestView): PullRequestDetailView {
  return {
    pullRequest: pr,
    body: "",
    labels: [],
    labelsTruncated: false,
    reviewers: seedReviewers(pr),
    reviewersTruncated: false,
    commits: [],
    commitCount: 0,
    comments: [],
    commentsTruncated: false,
    reviewThreads: [],
    reviewThreadsTruncated: false,
    checks: [],
    checksTruncated: false,
    checksBehind: false,
    mergeCommitSha: "",
    mergedBy: "",
    closedAtMs: null,
    nodeId: "",
    viewerCanUpdate: false,
    mergeMethods: [],
    autoMergeEnabled: false,
    autoMergeMethod: null,
    autoMergeAllowed: false,
    defaultBranch: "",
    viewerPermission: "",
    viewerCanClose: false,
    viewerCanReopen: false,
    // Nothing is known until the detail comes: the footer waits for it.
    mergeability: { blocker: null, unknown: true, reason: "" },
    fetchedAtMs: null,
    lastError: "",
    fetchFailed: false,
    refreshing: false,
  };
}

export interface SeedReadiness {
  /** Null for an open pull request: the verdict waits for the detail. */
  headline: Readiness["headline"] | null;
  /** Without their buttons. */
  rows: ReadinessRow[];
  /** An open pull request: Review ▾ and Merge are on their way. */
  footerPending: boolean;
}

/** Rows that read the fields only a poll's full fetch fills in; a summary-only row has none of them. */
const FULL_ROW_ONLY: ReadonlySet<RowId> = new Set<RowId>(["review", "review-request", "review-stale", "conflicts", "behind", "mergeable"]);

/**
 * readiness() on a seedDetail, keeping what the row knows. "Blocked by branch protection" goes:
 * it is what is left once every other reason is ruled out, and the conversations cannot be yet.
 */
export function seedReadiness(d: PullRequestDetailView, viewer: string, now: number): SeedReadiness {
  const pr = d.pullRequest;
  const r = readiness(d, viewer, false, now);
  const open = pr.state === "open";
  const rows = r.rows.filter((row) => row.id !== "blocked" && (pr.mergeState !== "" || !open || !FULL_ROW_ONLY.has(row.id))).map((row) => ({ ...row, action: null, task: null }));
  return { headline: open ? null : r.headline, rows, footerPending: open };
}
