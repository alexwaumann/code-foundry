/** Pull requests as api/gh answers them, for tests that need a few fields of one. */
import type { DashboardView, PullRequestDetailView, PullRequestView } from "@/api/gh";

/** An open pull request, acme/app#42 unless told otherwise. */
export function pullRequestView(o: Partial<PullRequestView> = {}): PullRequestView {
  return {
    repoSlug: "acme/app",
    number: 42,
    title: "A change",
    author: "alex",
    url: "https://github.com/acme/app/pull/42",
    state: "open",
    draft: false,
    headRef: "feat/x",
    headSha: "111",
    baseRef: "main",
    baseSha: "000",
    review: null,
    checks: { state: "pending", total: 1, passed: 0, failed: 0, pending: 1, skipped: 0 },
    createdAtMs: 1000,
    updatedAtMs: 1000,
    mergedAtMs: null,
    mergeable: "mergeable",
    mergeState: "clean",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    comments: 0,
    reviews: 0,
    latestReviews: [],
    reviewRequests: [],
    isCrossRepository: false,
    headRepoSlug: "acme/app",
    partial: false,
    nodeId: "",
    revision: 0,
    status: "open",
    needs: [],
    ...o,
  };
}

/** A dashboard with nothing but what o says. */
export function dashboardView(o: Partial<DashboardView> = {}): DashboardView {
  return {
    viewer: null,
    authenticated: true,
    authored: [],
    reviewRequested: [],
    reviewed: [],
    recentlyMerged: [],
    recentlyMergedTotal: 0,
    dashboardsDisabled: false,
    stats: { months: [], commitsSource: "", fetchedAtMs: null, lastError: "" },
    fetchedAtMs: 1000,
    lastError: "",
    trackedSlugs: ["acme/app"],
    projectOpen: { pullRequests: [], totalCount: 0, searchUrl: "" },
    projectMerged: { pullRequests: [], totalCount: 0, searchUrl: "" },
    projectsFetchedAtMs: 1000,
    projectsLastError: "",
    ...o,
  };
}

/** A detail of pr with nothing else in it but what o says. */
export const detailView = (pr: PullRequestView, o: Partial<PullRequestDetailView> = {}): PullRequestDetailView =>
  ({ pullRequest: pr, body: "", comments: [], commits: [], checks: [], reviewers: [], reviewThreads: [], refreshing: false, fetchFailed: false, ...o }) as unknown as PullRequestDetailView;
