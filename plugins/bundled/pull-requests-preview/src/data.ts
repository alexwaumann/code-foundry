/** What the two pages ask the app for: the fields they show, and the types of what they get. */
import { useMemo } from "react";
import { useResource, type GetDashboardResponse, type GetPullRequestDetailResponse, type PullRequestTarget, type Selected } from "@cf/view";

const all = { projects: true };
const row = [
  "repoSlug", "number", "title", "author", "state", "draft", "partial", "headRef", "headSha", "checks", "mergeable", "mergeStateStatus",
  "reviewDecision", "reviewRequests", "latestReviews", "commentCount", "reviewCount", "additions", "deletions", "updatedAt", "mergedAt",
] as const;
const lists = ["authored", "reviewRequested", "reviewed", "recentlyMerged", "projectOpen.pullRequests", "projectMerged.pullRequests"] as const;
const board = [
  ...lists.flatMap(list => row.map(field => `${list}.${field}` as const)),
  "projectOpen.totalCount", "projectOpen.searchUrl", "projectMerged.totalCount", "projectMerged.searchUrl", "viewer.login", "trackedSlugs", "stats.months",
] as const;
const status = ["dashboardsDisabled", "authenticated", "lastError", "projectsLastError", "stats.lastError", "fetchedAt", "projectsFetchedAt"] as const;

export type Board = Selected<GetDashboardResponse, typeof board[number]>;
export type BoardPullRequest = Board["authored"][number];
export type Status = Selected<GetDashboardResponse, typeof status[number]>;

/** The lists and the charts. Without the times of the last fetch, which move each minute: the rows are sent again only when one of them changed. */
export const useBoard = () => useResource("pr.dashboard", all, board);
/** When the lists were fetched, and what went wrong. */
export const useStatus = () => useResource("pr.dashboard", all, status);

const standing = [
  "detail.pullRequest", "detail.checks", "detail.checksTruncated", "detail.reviewers", "detail.reviewersTruncated", "detail.commitCount",
  "detail.viewerCanUpdate", "detail.viewerCanClose", "detail.viewerCanReopen", "detail.defaultBranch",
  "detail.mergeMethodsAllowed", "detail.autoMergeAllowed", "detail.autoMergeEnabled", "detail.autoMergeMethod",
  "detail.mergeCommitSha", "detail.mergedBy", "detail.closedAt",
  "detail.fetchedAt", "detail.refreshing", "detail.fetchFailed", "detail.lastError",
] as const;
const written = [
  "detail.body", "detail.labels", "detail.labelsTruncated", "detail.commits",
  "detail.comments", "detail.commentsTruncated", "detail.reviewThreads", "detail.reviewThreadsTruncated",
] as const;

export type Detail = NonNullable<Selected<GetPullRequestDetailResponse, typeof standing[number] | typeof written[number]>["detail"]>;

/**
 * One pull request. All of it is of the commit in its headSha, the one that a merge or a review
 * from this page names. "pr.summary" and "pr.checks" can already be of a newer one.
 *
 * Asked for in two parts, so that a check that ends does not send the conversations again.
 */
export function useDetail(target: PullRequestTarget) {
  const { data: now, error, loading } = useResource("pr.detail", target, standing);
  const { data: texts } = useResource("pr.detail", target, written);
  const detail = useMemo((): Detail | undefined => now?.detail && texts?.detail && { ...now.detail, ...texts.detail }, [now, texts]);
  return { detail, error, loading: loading || !!now && !texts };
}
