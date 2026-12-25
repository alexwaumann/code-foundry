import { create, fromJsonString } from "@bufbuild/protobuf";
import {
  CheckConclusion,
  CheckRollupState,
  CheckStatus,
  DiffSide,
  GhService,
  MergeBlocker,
  Mergeable,
  MergeStateStatus,
  PullRequestCommentKind,
  PullRequestDetailSchema,
  PullRequestMergeMethod,
  PullRequestNeedKind,
  PullRequestReviewState,
  PullRequestSchema,
  PullRequestState,
  PullRequestStatus,
  ReviewDecision,
  ReviewReason,
  ReviewerKind,
  type ActivityStats,
  type CheckRollup,
  type CheckRun,
  type GhEvent,
  type MonthActivity,
  type ProjectPullRequests,
  type PullRequest,
  type PullRequestComment,
  type PullRequestDetail,
  type ReviewerCandidate,
} from "@/gen/codefoundry/v1/gh_pb";
import { GetBranchesPullRequestsResponseSchema } from "@/gen/codefoundry/v1/gh_pb";
import { Code, ConnectError } from "@connectrpc/connect";
import { invokeCommand } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";
import { read, WINDOW } from "./reads";
import { ms } from "./timestamp";

// View models for GhService's reads. Generated types stay in src/api.

export type RollupStateView = "none" | "pending" | "success" | "failure" | "error" | "expected";
export type ReviewView = "approved" | "changes_requested" | "review_required" | null;
export type PrStateView = "open" | "closed" | "merged" | "unknown";

export interface CheckRollupView {
  state: RollupStateView;
  total: number;
  passed: number;
  failed: number;
  pending: number;
  skipped: number;
}

export interface CheckRunView {
  name: string;
  workflow: string;
  url: string;
  conclusion: string; // lower case GitHub conclusion, "" while running
}

export type MergeableView = "mergeable" | "conflicting" | "unknown" | null;

/**
 * What an open pull request waits for, the most pressing, in this order: the first five need
 * its author. "" when it is not open, or not read yet (partial). The daemon's
 * (internal/store/gh/pr_needs.go): a view shows it, and works none of it out again.
 */
export type PrStatusView =
  | ""
  | "conflicts"
  | "checks-failing"
  | "changes-requested"
  | "behind"
  | "blocked"
  | "draft"
  | "awaiting-review"
  | "no-reviewers"
  | "checks-running"
  | "ready"
  | "open";

/** One thing that a pull request needs of the viewer, as the daemon says it (pr_needs.go). */
export interface PrNeedView {
  /** Their review of somebody else's; of their own, what keeps it from merging that is theirs to do. */
  kind: "review" | "conflicts" | "checks" | "changes" | "behind" | "blocked";
  /** A review's: asked by name, through a team, changed since their review, or that review dismissed. */
  reason: "" | "requested" | "team" | "new-commits" | "dismissed";
  /** Of changes: the author pushed after every review that asked for them. */
  pushedSince: boolean;
}

export interface ReviewEntryView {
  author: string;
  /** Lower case GitHub review state ("approved", "changes_requested", ...); "" if unknown. */
  state: string;
  submittedAtMs: number | null;
  /** The head commit the review was submitted on; "" when GitHub has none (a force-push dropped it). */
  commitSha: string;
}

export interface PullRequestView {
  repoSlug: string;
  number: number;
  title: string;
  author: string;
  url: string;
  state: PrStateView;
  draft: boolean;
  headRef: string;
  /** The head commit (full SHA); "" if unknown. The merge button sends it as pr.merge's head. */
  headSha: string;
  baseRef: string;
  /** The base branch's head commit (full SHA) when GitHub last computed the PR; "" if unknown. */
  baseSha: string;
  review: ReviewView;
  checks: CheckRollupView;
  createdAtMs: number | null;
  updatedAtMs: number | null;
  mergedAtMs: number | null;
  // Detail the poll keeps for every PR in the viewer's scope (open PRs only for the
  // review and merge fields).
  mergeable: MergeableView;
  /** Lower case GitHub merge state ("clean", "blocked", "behind", ...); "" if unknown. */
  mergeState: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  comments: number;
  reviews: number;
  /** The first 10 of them. */
  latestReviews: ReviewEntryView[];
  /** Pending review requests: logins and "org/team". The first 10 of them. */
  reviewRequests: string[];
  /** How many of each GitHub has; undefined where it was not counted (a closed pull request). */
  latestReviewsTotal?: number;
  reviewRequestsTotal?: number;
  isCrossRepository: boolean;
  /** "owner/name" of the head repository (open pull requests only); "" when unknown or the fork was deleted. */
  headRepoSlug: string;
  /** Only the poll's fingerprint is known yet (title and details empty). */
  partial: boolean;
  /** GitHub's node id: the same one when its repository is renamed. "" until known. */
  nodeId: string;
  /** The daemon's count of its changes: of two answers the higher is the newer, whichever arrived last. 0: unknown. */
  revision: number;
  status: PrStatusView;
  /** What of it the viewer should do, the most pressing first; empty when nothing. */
  needs: PrNeedView[];
}

export interface MonthView {
  /** "YYYY-MM"; "" when never fetched. */
  month: string;
  commits: number;
  merged: number;
}

export interface StatsView {
  /** The last six calendar months, newest first (months[0] is the current one); empty until fetched. */
  months: MonthView[];
  commitsSource: string;
  fetchedAtMs: number | null;
  lastError: string;
}

export interface ViewerView {
  login: string;
  name: string;
  url: string;
}

export interface DashboardView {
  viewer: ViewerView | null;
  authenticated: boolean;
  authored: PullRequestView[];
  reviewRequested: PullRequestView[];
  /** Open PRs the viewer reviewed and did not author. */
  reviewed: PullRequestView[];
  recentlyMerged: PullRequestView[];
  /** GitHub's match count for recentlyMerged, which has the first 50. */
  recentlyMergedTotal: number;
  /** github.dashboards_enabled is off: the lists are empty and not polled. */
  dashboardsDisabled: boolean;
  stats: StatsView;
  fetchedAtMs: number | null;
  lastError: string;
  trackedSlugs: string[];
  /**
   * The Pull Requests page's project-wide lists, over the tracked repositories only: open
   * PRs the viewer did not author, is not asked to review and has not reviewed (GitHub's
   * index can lag, so one may also be in the lists above), and every PR merged in the last
   * 7 days. Empty while nothing is tracked or dashboards are disabled. Nothing but the
   * Pull Requests page reads them.
   */
  projectOpen: ProjectPullRequestsView;
  projectMerged: ProjectPullRequestsView;
  /** When the project lists were last fetched (the same poll cycle as the lists above); null if never. The polled event carries it too. */
  projectsFetchedAtMs: number | null;
  /** The project lists' last fetch error; they are then the last good ones. */
  projectsLastError: string;
}

/** One project-wide pull request search (DashboardView.projectOpen, projectMerged). */
export interface ProjectPullRequestsView {
  /** The first matches (up to 50), most recently updated first. */
  pullRequests: PullRequestView[];
  /** GitHub's match count: exact, even when pullRequests is capped. */
  totalCount: number;
  /** The same search on github.com; "" before the first fetch. */
  searchUrl: string;
}

/** A tracked repository's default branch head and its checks (DefaultBranchStatus). */
export interface DefaultBranchView {
  branch: string;
  rollup: CheckRollupView;
  /** The failed checks, failed first by workflow and name. */
  failing: CheckRunView[];
  /** When a poll last confirmed this state; null while only an error is known. */
  fetchedAtMs: number | null;
  lastError: string;
}

/** GetRepoActivity, as far as the GUI reads it (the Projects index's Default branch column). */
export interface RepoActivityView {
  repoSlug: string;
  /** Null until a poll included the repository. */
  defaultBranch: DefaultBranchView | null;
}

export interface BranchPullRequestsView {
  pullRequests: PullRequestView[];
  fetchedAtMs: number | null;
  lastError: string;
}

/**
 * GhService notification: re-read the cached data, except "polled", which carries the
 * last poll's time and error itself (sent after every poll; the others only on change).
 */
export type GhEventView =
  | { kind: "polled"; fetchedAtMs: number | null; lastError: string; projectsFetchedAtMs: number | null; projectsLastError: string }
  | { kind: "viewer" }
  | { kind: "dashboard" }
  | { kind: "repoActivity"; repoSlug: string }
  | { kind: "branchPullRequests"; repoSlug: string; headRef: string }
  | { kind: "pullRequestDetail"; repoSlug: string; number: number }
  | { kind: "pullRequestChanged"; repoSlug: string; number: number; headRef: string; pullRequest: PullRequestView };

// ---- Pull request detail panel (GetPullRequestDetail, ListReviewerCandidates) ------
// Reads only. Its actions are daemon commands (pr.revert, pr.request-review, pr.review, pr.get --fresh):
// the GUI invokes them with runCommand, like the palette and the CLI.

/** A submitted review's state; "" when there is none (only requested) or unknown. */
export type ReviewStateView = "" | "pending" | "commented" | "approved" | "changes_requested" | "dismissed";
export type CommentKindView = "issue_comment" | "review" | "review_comment" | "unknown";
export type DiffSideView = "left" | "right" | null;
export type ReviewerKindView = "user" | "team";

export interface PullRequestLabelView {
  name: string;
  /** Hex without "#". */
  color: string;
}

export interface PullRequestReviewerView {
  /** User login, or "org/team". */
  login: string;
  isTeam: boolean;
  isBot: boolean;
  avatarUrl: string;
  /** The latest submitted review; "" when only requested. */
  state: ReviewStateView;
  submittedAtMs: number | null;
  /** A review request is pending (after a review too: re-requested). */
  requested: boolean;
  /** Commits landed after the latest review. */
  stale: boolean;
}

export interface PullRequestCommitView {
  sha: string;
  shortSha: string;
  headline: string;
  /** GitHub login; "" when the commit email maps to no account. */
  authorLogin: string;
  authorName: string;
  committedAtMs: number | null;
}

export interface PullRequestCommentView {
  id: string;
  kind: CommentKindView;
  author: string;
  authorIsBot: boolean;
  authorAvatarUrl: string;
  /** Markdown. */
  body: string;
  createdAtMs: number | null;
  url: string;
  /** Review comments: the file. */
  path: string;
  /** Reviews: the review's state. */
  reviewState: ReviewStateView;
}

export interface ReviewThreadView {
  id: string;
  path: string;
  /** Current line, or the original one when outdated; 0 if unknown. */
  line: number;
  side: DiffSideView;
  isResolved: boolean;
  isOutdated: boolean;
  /** The first 20, oldest first. */
  comments: PullRequestCommentView[];
  commentsTruncated: boolean;
}

/** A check with its lifecycle, for the detail panel's checks list. */
export interface CheckView extends CheckRunView {
  /** Lower case GitHub status ("completed", "in_progress", "queued", ...); "" if unknown. */
  status: string;
  description: string;
  startedAtMs: number | null;
  completedAtMs: number | null;
}

export interface PullRequestDetailView {
  /**
   * Its head commit is the one that the rest of the detail (the commits, the checks, the
   * diff) is of, so an action on what the viewer was shown (a merge, a review) names it. The
   * lists may have a later push already (stores/gh.ts joinDetail).
   */
  pullRequest: PullRequestView;
  body: string;
  labels: PullRequestLabelView[];
  /** The first 20; labelsTruncated says there are more. */
  labelsTruncated: boolean;
  /** Requested first, then most recent review first. */
  reviewers: PullRequestReviewerView[];
  /** More than 50 latest reviews or pending requests exist than reviewers was built from. */
  reviewersTruncated: boolean;
  /** The last 100, oldest first; commitCount counts all. */
  commits: PullRequestCommitView[];
  commitCount: number;
  /**
   * Issue comments and reviews, oldest first. Inline comments are in reviewThreads, and so
   * are reviews that only carried them (COMMENTED, empty body): those are left out here.
   */
  comments: PullRequestCommentView[];
  /** Covers both streams: more than 100 issue comments or more than 100 reviews exist. */
  commentsTruncated: boolean;
  reviewThreads: ReviewThreadView[];
  reviewThreadsTruncated: boolean;
  /** Every check on the head commit, failed first. The rollup is pullRequest.checks. */
  checks: CheckView[];
  /** checks is incomplete: a page beyond the first failed (lastError says why) or there are too many. */
  checksTruncated: boolean;
  /** The rollup (pullRequest.checks) moved since checks was read: the rollup's counts are the newer ones. The window's own (stores/gh.ts). */
  checksBehind: boolean;
  mergeCommitSha: string;
  mergedBy: string;
  closedAtMs: number | null;
  /** GitHub's node id. */
  nodeId: string;
  /** Write access: may request reviewers, merge, and revert. */
  viewerCanUpdate: boolean;
  /** The merge methods the repository allows, in GitHub's order; empty if unknown. */
  mergeMethods: MergeMethodView[];
  /** Auto-merge is enabled: GitHub merges it once its requirements pass. */
  autoMergeEnabled: boolean;
  /** The enabled auto-merge's method; null while auto-merge is off. */
  autoMergeMethod: MergeMethodView | null;
  /** The repository allows auto-merge (its "Allow auto-merge" setting); false if unknown. */
  autoMergeAllowed: boolean;
  /** The repository's default branch; "" if unknown. A merge never deletes it. */
  defaultBranch: string;
  /** "admin" | "maintain" | "write" | "triage" | "read" | "". */
  viewerPermission: string;
  /** GitHub's viewerCanClose: the viewer may close it (its author, or triage access or more); GitHub reports it in any state. */
  viewerCanClose: boolean;
  /** GitHub's viewerCanReopen: it is closed, not merged, and the viewer may reopen it. */
  viewerCanReopen: boolean;
  fetchedAtMs: number | null;
  /** The last fetch's error when this is the cached copy (fetchFailed), or why checks is incomplete. */
  lastError: string;
  /** The cached copy, served because the fetch from GitHub failed (lastError says why). */
  fetchFailed: boolean;
  /** The cached copy, not current: a fetch is on its way, and pull_request_detail_updated says when it ended. */
  refreshing: boolean;
  /** Whether the viewer can merge it now, as the daemon decides it; pr.merge holds to the same. */
  mergeability: MergeabilityView;
}

/** What keeps the viewer from merging a pull request now (internal/store/gh/pr_mergeability.go). */
export type MergeBlockerView = "closed" | "merged" | "draft" | "access" | "conflicts" | "behind" | "blocked";

export interface MergeabilityView {
  /** What keeps the viewer from merging it; null when nothing does, as far as GitHub has said. */
  blocker: MergeBlockerView | null;
  /** With no blocker: GitHub has not said yet whether it can merge, or the viewer's access is not known. A merge is tried. */
  unknown: boolean;
  /** The blocker, or what is not known, for people to read; "" when it can merge. */
  reason: string;
}

/** pr.merge's method arg: a merge commit, squash, or rebase. */
export type MergeMethodView = "merge" | "squash" | "rebase";

export interface ReviewerCandidateView {
  id: string;
  kind: ReviewerKindView;
  /** User login, or "org/team". */
  login: string;
  name: string;
  avatarUrl: string;
  isRequested: boolean;
}

export interface ReviewerCandidatesView {
  /** The pending requests, then (for a query) GitHub's matches, each by login; the author is left out. */
  candidates: ReviewerCandidateView[];
}

const rollupStates: Record<CheckRollupState, RollupStateView> = {
  [CheckRollupState.UNSPECIFIED]: "none",
  [CheckRollupState.PENDING]: "pending",
  [CheckRollupState.SUCCESS]: "success",
  [CheckRollupState.FAILURE]: "failure",
  [CheckRollupState.ERROR]: "error",
  [CheckRollupState.EXPECTED]: "expected",
};

const reviews: Record<ReviewDecision, ReviewView> = {
  [ReviewDecision.UNSPECIFIED]: null,
  [ReviewDecision.APPROVED]: "approved",
  [ReviewDecision.CHANGES_REQUESTED]: "changes_requested",
  [ReviewDecision.REVIEW_REQUIRED]: "review_required",
};

const mergeables: Record<Mergeable, MergeableView> = {
  [Mergeable.UNSPECIFIED]: null,
  [Mergeable.MERGEABLE]: "mergeable",
  [Mergeable.CONFLICTING]: "conflicting",
  [Mergeable.UNKNOWN]: "unknown",
};

const mergeMethodViews: Record<PullRequestMergeMethod, MergeMethodView | null> = {
  [PullRequestMergeMethod.UNSPECIFIED]: null,
  [PullRequestMergeMethod.MERGE]: "merge",
  [PullRequestMergeMethod.SQUASH]: "squash",
  [PullRequestMergeMethod.REBASE]: "rebase",
};

/** Lower-cased enum name without its prefix; "" for UNSPECIFIED. */
function enumName(names: Record<number, string>, v: number): string {
  return v === 0 ? "" : (names[v] ?? "").toLowerCase();
}

const prStates: Record<PullRequestState, PrStateView> = {
  [PullRequestState.UNSPECIFIED]: "unknown",
  [PullRequestState.OPEN]: "open",
  [PullRequestState.CLOSED]: "closed",
  [PullRequestState.MERGED]: "merged",
};

const prStatuses: Record<PullRequestStatus, PrStatusView> = {
  [PullRequestStatus.UNSPECIFIED]: "",
  [PullRequestStatus.CONFLICTS]: "conflicts",
  [PullRequestStatus.CHECKS_FAILING]: "checks-failing",
  [PullRequestStatus.CHANGES_REQUESTED]: "changes-requested",
  [PullRequestStatus.BEHIND]: "behind",
  [PullRequestStatus.BLOCKED]: "blocked",
  [PullRequestStatus.DRAFT]: "draft",
  [PullRequestStatus.AWAITING_REVIEW]: "awaiting-review",
  [PullRequestStatus.NO_REVIEWERS]: "no-reviewers",
  [PullRequestStatus.CHECKS_RUNNING]: "checks-running",
  [PullRequestStatus.READY]: "ready",
  [PullRequestStatus.OPEN]: "open",
};

const needKinds: Record<PullRequestNeedKind, PrNeedView["kind"] | null> = {
  [PullRequestNeedKind.UNSPECIFIED]: null,
  [PullRequestNeedKind.REVIEW]: "review",
  [PullRequestNeedKind.CONFLICTS]: "conflicts",
  [PullRequestNeedKind.CHECKS]: "checks",
  [PullRequestNeedKind.CHANGES]: "changes",
  [PullRequestNeedKind.BEHIND]: "behind",
  [PullRequestNeedKind.BLOCKED]: "blocked",
};

const reviewReasons: Record<ReviewReason, PrNeedView["reason"]> = {
  [ReviewReason.UNSPECIFIED]: "",
  [ReviewReason.REQUESTED]: "requested",
  [ReviewReason.TEAM]: "team",
  [ReviewReason.NEW_COMMITS]: "new-commits",
  [ReviewReason.DISMISSED]: "dismissed",
};

/** The needs this version knows: a newer daemon's other kind is none it can show. */
function toNeedViews(needs: PullRequest["needs"]): PrNeedView[] {
  return needs.flatMap((n) => {
    const kind = n.kind in needKinds ? needKinds[n.kind] : null;
    return kind ? [{ kind, reason: n.reason in reviewReasons ? reviewReasons[n.reason] : "", pushedSince: n.pushedSince }] : [];
  });
}

export function toRollupView(r: CheckRollup | undefined): CheckRollupView {
  return {
    state: r ? rollupStates[r.state] : "none",
    total: r?.total ?? 0,
    passed: r?.passed ?? 0,
    failed: r?.failed ?? 0,
    pending: r?.pending ?? 0,
    skipped: r?.skipped ?? 0,
  };
}

function toCheckRunView(c: CheckRun): CheckRunView {
  return { name: c.name, workflow: c.workflow, url: c.url, conclusion: enumName(CheckConclusion, c.conclusion) };
}

export function toPullRequestView(p: PullRequest): PullRequestView {
  return {
    repoSlug: p.repoSlug,
    number: p.number,
    title: p.title,
    author: p.author,
    url: p.url,
    state: prStates[p.state],
    draft: p.draft,
    headRef: p.headRef,
    headSha: p.headSha,
    baseRef: p.baseRef,
    baseSha: p.baseSha,
    review: reviews[p.reviewDecision],
    checks: toRollupView(p.checks),
    createdAtMs: ms(p.createdAt),
    updatedAtMs: ms(p.updatedAt),
    mergedAtMs: ms(p.mergedAt),
    mergeable: mergeables[p.mergeable],
    mergeState: enumName(MergeStateStatus, p.mergeStateStatus),
    additions: p.additions,
    deletions: p.deletions,
    changedFiles: p.changedFiles,
    comments: p.commentCount,
    reviews: p.reviewCount,
    latestReviews: p.latestReviews.map((r) => ({ author: r.author, state: enumName(PullRequestReviewState, r.state), submittedAtMs: ms(r.submittedAt), commitSha: r.commitSha })),
    reviewRequests: p.reviewRequests,
    latestReviewsTotal: p.latestReviewsTotal,
    reviewRequestsTotal: p.reviewRequestsTotal,
    isCrossRepository: p.isCrossRepository,
    headRepoSlug: p.headRepoSlug,
    partial: p.partial,
    nodeId: p.nodeId,
    revision: p.revision,
    status: p.status in prStatuses ? prStatuses[p.status] : "", // a newer daemon's value: none this build shows
    needs: toNeedViews(p.needs),
  };
}

function toMonthView(m: MonthActivity | undefined): MonthView {
  return { month: m?.month ?? "", commits: m?.commits ?? 0, merged: m?.merged ?? 0 };
}

export function toStatsView(s: ActivityStats | undefined): StatsView {
  return {
    months: (s?.months ?? []).map(toMonthView),
    commitsSource: s?.commitsSource ?? "",
    fetchedAtMs: ms(s?.fetchedAt),
    lastError: s?.lastError ?? "",
  };
}

export function toGhEventView(e: GhEvent): GhEventView | null {
  const g = e.event;
  switch (g.case) {
    case "polled":
      return {
        kind: "polled",
        fetchedAtMs: ms(g.value.fetchedAt),
        lastError: g.value.lastError,
        projectsFetchedAtMs: ms(g.value.projectsFetchedAt),
        projectsLastError: g.value.projectsLastError,
      };
    case "viewerUpdated":
      return { kind: "viewer" };
    case "dashboardUpdated":
      return { kind: "dashboard" };
    case "repoActivityUpdated":
      return { kind: "repoActivity", repoSlug: g.value.repoSlug };
    case "branchPullRequestsUpdated":
      return { kind: "branchPullRequests", repoSlug: g.value.repoSlug, headRef: g.value.headRef };
    case "pullRequestDetailUpdated":
      return { kind: "pullRequestDetail", repoSlug: g.value.repoSlug, number: g.value.number };
    case "pullRequestChanged":
      return g.value.pullRequest
        ? {
            kind: "pullRequestChanged",
            repoSlug: g.value.repoSlug,
            number: g.value.number,
            headRef: g.value.headRef,
            pullRequest: toPullRequestView(g.value.pullRequest),
          }
        : null;
    default:
      return null;
  }
}

/** GetViewer: the authenticated GitHub user from the daemon's snapshot (no GitHub call); null until known. */
export async function getViewer(conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<ViewerView | null> {
  const c = await conn.client(GhService);
  const r = await c.getViewer({}, { signal });
  return r.viewer ? { login: r.viewer.login, name: r.viewer.name, url: r.viewer.url } : null;
}

/** GetDashboard: the viewer's pull request lists in every repository (the daemon's last poll). */
export async function getDashboard(conn: DaemonConnection = daemon, signal?: AbortSignal, opts?: { watchProjects?: boolean }): Promise<DashboardView> {
  const c = await conn.client(GhService);
  const r = await c.getDashboard(opts?.watchProjects ? { watchProjects: true } : {}, { signal });
  return {
    viewer: r.viewer ? { login: r.viewer.login, name: r.viewer.name, url: r.viewer.url } : null,
    authenticated: r.authenticated,
    authored: r.authored.map(toPullRequestView),
    reviewRequested: r.reviewRequested.map(toPullRequestView),
    reviewed: r.reviewed.map(toPullRequestView),
    recentlyMerged: r.recentlyMerged.map(toPullRequestView),
    recentlyMergedTotal: r.recentlyMergedTotal,
    dashboardsDisabled: r.dashboardsDisabled,
    stats: toStatsView(r.stats),
    fetchedAtMs: ms(r.fetchedAt),
    lastError: r.lastError,
    trackedSlugs: r.trackedSlugs,
    projectOpen: toProjectPullRequestsView(r.projectOpen),
    projectMerged: toProjectPullRequestsView(r.projectMerged),
    projectsFetchedAtMs: ms(r.projectsFetchedAt),
    projectsLastError: r.projectsLastError,
  };
}

function toProjectPullRequestsView(p: ProjectPullRequests | undefined): ProjectPullRequestsView {
  return { pullRequests: (p?.pullRequests ?? []).map(toPullRequestView), totalCount: p?.totalCount ?? 0, searchUrl: p?.searchUrl ?? "" };
}

/** The GitHub conclusions of project.list's checks ("timed-out") in the words of the window's ("timed_out"). */
const conclusionWords = (c: string | undefined): string => (c ?? "").replaceAll("-", "_");

/**
 * A project's repository on GitHub as project.list gives it (its `activity`): its default
 * branch and that branch's checks. Null default branch off GitHub and until a poll read it.
 */
export async function getRepoActivity(projectId: string, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<RepoActivityView> {
  const r = await read("project.list", { project: projectId }, { conn, signal, select: ["items.activity.repo", "items.activity.defaultBranch"] });
  const a = r.items[0]?.activity;
  const d = a?.defaultBranch;
  return {
    repoSlug: a?.repo ?? "",
    defaultBranch: d
      ? {
          branch: d.branch,
          rollup: { state: d.checks?.state ?? "none", total: d.checks?.total ?? 0, passed: d.checks?.passed ?? 0, failed: d.checks?.failed ?? 0, pending: d.checks?.pending ?? 0, skipped: d.checks?.skipped ?? 0 },
          failing: d.failing.map((c) => ({ name: c.name, workflow: c.workflow ?? "", url: c.url ?? "", conclusion: conclusionWords(c.conclusion) })),
          fetchedAtMs: d.fetchedAt ? Date.parse(d.fetchedAt) : null,
          lastError: d.error ?? "",
        }
      : null,
  };
}

export interface BranchPullRequestsQuery {
  repoSlug: string;
  headRef: string;
}

/** One branch's pull requests: pr.branches with that branch alone. */
export async function getBranchPullRequests(
  repoSlug: string,
  headRef: string,
  conn: DaemonConnection = daemon,
  signal?: AbortSignal,
): Promise<BranchPullRequestsView> {
  const [e] = await getBranchesPullRequests([{ repoSlug, headRef }], conn, signal);
  return { pullRequests: e?.pullRequests ?? [], fetchedAtMs: e?.fetchedAtMs ?? null, lastError: e?.lastError ?? "" };
}

export interface BranchPullRequestsBatchEntry extends BranchPullRequestsView {
  repoSlug?: string;
  headRef?: string;
}

/**
 * The pull requests of several branches, in the order asked, from the daemon's copy
 * (pr.branches, the window's own); each branch stays in the GitHub poll for 10 minutes.
 */
export async function getBranchesPullRequests(
  branches: readonly BranchPullRequestsQuery[],
  conn: DaemonConnection = daemon,
  signal?: AbortSignal,
): Promise<BranchPullRequestsBatchEntry[]> {
  if (branches.length === 0) return [];
  const res = await invokeCommand("pr.branches", WINDOW, { branches: JSON.stringify(branches.map((b) => ({ repo: b.repoSlug, branch: b.headRef }))) }, conn, { signal });
  const r = fromJsonString(GetBranchesPullRequestsResponseSchema, res.resultJson, { ignoreUnknownFields: true });
  return r.entries.map((e) => ({
    repoSlug: e.repoSlug,
    headRef: e.headRef,
    pullRequests: e.pullRequests.map(toPullRequestView),
    fetchedAtMs: ms(e.fetchedAt),
    lastError: e.lastError,
  }));
}

// ---- Pull request detail panel ------------------------------------------------------

const reviewStates: Record<PullRequestReviewState, ReviewStateView> = {
  [PullRequestReviewState.UNSPECIFIED]: "",
  [PullRequestReviewState.PENDING]: "pending",
  [PullRequestReviewState.COMMENTED]: "commented",
  [PullRequestReviewState.APPROVED]: "approved",
  [PullRequestReviewState.CHANGES_REQUESTED]: "changes_requested",
  [PullRequestReviewState.DISMISSED]: "dismissed",
};

const commentKinds: Record<PullRequestCommentKind, CommentKindView> = {
  [PullRequestCommentKind.UNSPECIFIED]: "unknown",
  [PullRequestCommentKind.ISSUE_COMMENT]: "issue_comment",
  [PullRequestCommentKind.REVIEW]: "review",
  [PullRequestCommentKind.REVIEW_COMMENT]: "review_comment",
};

const diffSides: Record<DiffSide, DiffSideView> = {
  [DiffSide.UNSPECIFIED]: null,
  [DiffSide.LEFT]: "left",
  [DiffSide.RIGHT]: "right",
};

const reviewerKinds: Record<ReviewerKind, ReviewerKindView> = {
  [ReviewerKind.UNSPECIFIED]: "user",
  [ReviewerKind.USER]: "user",
  [ReviewerKind.TEAM]: "team",
};

function toCommentView(c: PullRequestComment): PullRequestCommentView {
  return {
    id: c.id,
    kind: commentKinds[c.kind],
    author: c.author,
    authorIsBot: c.authorIsBot,
    authorAvatarUrl: c.authorAvatarUrl,
    body: c.body,
    createdAtMs: ms(c.createdAt),
    url: c.url,
    path: c.path,
    reviewState: reviewStates[c.reviewState],
  };
}

function toCheckView(c: CheckRun): CheckView {
  return {
    ...toCheckRunView(c),
    status: enumName(CheckStatus, c.status),
    description: c.description,
    startedAtMs: ms(c.startedAt),
    completedAtMs: ms(c.completedAt),
  };
}

export function toPullRequestDetailView(d: PullRequestDetail): PullRequestDetailView {
  return {
    pullRequest: toPullRequestView(d.pullRequest ?? create(PullRequestSchema)),
    body: d.body,
    labels: d.labels.map((l) => ({ name: l.name, color: l.color })),
    labelsTruncated: d.labelsTruncated,
    reviewers: d.reviewers.map((r) => ({
      login: r.login,
      isTeam: r.isTeam,
      isBot: r.isBot,
      avatarUrl: r.avatarUrl,
      state: reviewStates[r.state],
      submittedAtMs: ms(r.submittedAt),
      requested: r.requested,
      stale: r.stale,
    })),
    reviewersTruncated: d.reviewersTruncated,
    commits: d.commits.map((c) => ({
      sha: c.sha,
      shortSha: c.sha.slice(0, 7),
      headline: c.headline,
      authorLogin: c.authorLogin,
      authorName: c.authorName,
      committedAtMs: ms(c.committedAt),
    })),
    commitCount: d.commitCount,
    comments: d.comments.map(toCommentView),
    commentsTruncated: d.commentsTruncated,
    reviewThreads: d.reviewThreads.map((t) => ({
      id: t.id,
      path: t.path,
      line: t.line,
      side: diffSides[t.side],
      isResolved: t.isResolved,
      isOutdated: t.isOutdated,
      comments: t.comments.map(toCommentView),
      commentsTruncated: t.commentsTruncated,
    })),
    reviewThreadsTruncated: d.reviewThreadsTruncated,
    checks: d.checks.map(toCheckView),
    checksTruncated: d.checksTruncated,
    checksBehind: false,
    mergeCommitSha: d.mergeCommitSha,
    mergedBy: d.mergedBy,
    closedAtMs: ms(d.closedAt),
    nodeId: d.nodeId,
    viewerCanUpdate: d.viewerCanUpdate,
    mergeMethods: d.mergeMethodsAllowed.map((m) => mergeMethodViews[m]).filter((m): m is MergeMethodView => m !== null),
    autoMergeEnabled: d.autoMergeEnabled,
    autoMergeMethod: d.autoMergeEnabled ? mergeMethodViews[d.autoMergeMethod] : null,
    autoMergeAllowed: d.autoMergeAllowed,
    defaultBranch: d.defaultBranch,
    viewerPermission: d.viewerPermission,
    viewerCanClose: d.viewerCanClose,
    viewerCanReopen: d.viewerCanReopen,
    fetchedAtMs: ms(d.fetchedAt),
    lastError: d.lastError,
    fetchFailed: d.fetchFailed,
    refreshing: d.refreshing,
    mergeability: toMergeabilityView(d.mergeability),
  };
}

const mergeBlockers: Record<MergeBlocker, MergeBlockerView | null> = {
  [MergeBlocker.UNSPECIFIED]: null,
  [MergeBlocker.CLOSED]: "closed",
  [MergeBlocker.MERGED]: "merged",
  [MergeBlocker.DRAFT]: "draft",
  [MergeBlocker.ACCESS]: "access",
  [MergeBlocker.CONFLICTS]: "conflicts",
  [MergeBlocker.BEHIND]: "behind",
  [MergeBlocker.BLOCKED]: "blocked",
};

/** A newer daemon's blocker this build does not know still blocks: its reason says why. */
function toMergeabilityView(m: PullRequestDetail["mergeability"]): MergeabilityView {
  const blocker = m === undefined ? null : m.blocker in mergeBlockers ? mergeBlockers[m.blocker] : "blocked";
  return { blocker, unknown: m?.unknown ?? false, reason: m?.reason ?? "" };
}

export function toReviewerCandidateView(c: ReviewerCandidate): ReviewerCandidateView {
  return { id: c.id, kind: reviewerKinds[c.kind], login: c.login, name: c.name, avatarUrl: c.avatarUrl, isRequested: c.isRequested };
}

/** GetPullRequestDetail: any cached copy answers at once, unless refresh (see GhService). */
export async function getPullRequestDetail(
  repoSlug: string,
  number: number,
  refresh = false,
  conn: DaemonConnection = daemon,
  signal?: AbortSignal,
): Promise<PullRequestDetailView> {
  const c = await conn.client(GhService);
  try {
    const r = await c.getPullRequestDetail({ repoSlug, number, refresh }, { signal });
    return toPullRequestDetailView(r.detail ?? create(PullRequestDetailSchema));
  } catch (err) {
    // The resource keeps only a message: mark NOT_FOUND so views can tell it apart.
    if (err instanceof ConnectError && err.code === Code.NotFound) throw new Error(NOT_FOUND_PREFIX + err.rawMessage, { cause: err });
    throw err;
  }
}

const NOT_FOUND_PREFIX = "not found: ";

/** Whether a detail read's error message (errorMessage of what getPullRequestDetail threw) is NOT_FOUND. */
export function isNotFoundMessage(message: string | null | undefined): boolean {
  return (message ?? "").startsWith(NOT_FOUND_PREFIX);
}

/** The new pull request's number in pr.revert's result JSON ({number}); null if it has none. */
export function parseRevertResult(resultJson: string): { number: number } | null {
  try {
    const v = JSON.parse(resultJson) as { number?: unknown };
    const number = Number(v.number);
    if (!Number.isInteger(number) || number <= 0) return null;
    return { number };
  } catch {
    return null;
  }
}

/** What pr.merge did, from its result JSON ({merged, branchDeleted}); null if it is not one. */
export function parseMergeResult(resultJson: string): { merged: boolean; branchDeleted: boolean } | null {
  try {
    const v = JSON.parse(resultJson) as { merged?: unknown; branchDeleted?: unknown } | null;
    if (!v || typeof v !== "object") return null;
    return { merged: v.merged === true, branchDeleted: v.branchDeleted === true };
  } catch {
    return null;
  }
}

/**
 * The thread id in pr.task's result JSON (threadId: the thread it started or sent to); null
 * when there is none.
 */
export function parseThreadResult(resultJson: string): string | null {
  try {
    const v = JSON.parse(resultJson) as { threadId?: unknown } | null;
    return typeof v?.threadId === "string" && v.threadId !== "" ? v.threadId : null;
  } catch {
    return null;
  }
}

/** An empty query lists only the pending requests; otherwise GitHub matches login and name (up to 20). */
export async function listReviewerCandidates(
  repoSlug: string,
  number: number,
  query: string,
  conn: DaemonConnection = daemon,
  signal?: AbortSignal,
): Promise<ReviewerCandidatesView> {
  const c = await conn.client(GhService);
  const r = await c.listReviewerCandidates({ repoSlug, number, query }, { signal });
  return { candidates: r.candidates.map(toReviewerCandidateView) };
}
