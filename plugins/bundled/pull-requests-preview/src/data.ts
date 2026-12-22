/** What the two pages ask the app for: the fields they show, and the types of what they get. */
import { useMemo } from "react";
import { detailState } from "./detail.js";
import { useResource, type Dashboard, type PullRequestDetail, type PullRequestTarget, type Selected } from "@cf/view";

const all = { projects: true };
const row = [
  "repo", "number", "title", "author.login", "state", "draft", "partial", "head.branch", "head.sha", "checks", "mergeable", "mergeStatus",
  "review", "commentCount", "reviewCount", "additions", "deletions", "updatedAt", "mergedAt",
] as const;
const lists = ["authored", "reviewRequested", "reviewed", "recentlyMerged", "projectOpen", "projectMerged"] as const;
const board = [
  ...lists.flatMap(list => [...row.map(field => `${list}.items.${field}` as const), `${list}.total` as const]),
  "projectOpen.searchUrl", "projectMerged.searchUrl", "account.login", "trackedRepos", "stats.months",
] as const;
const status = ["disabled", "authenticated", "error", "projectsError", "stats.error", "fetchedAt", "projectsFetchedAt"] as const;

export type Board = Selected<Dashboard, typeof board[number]>;
export type BoardPullRequest = Board["authored"]["items"][number];
export type Status = Selected<Dashboard, typeof status[number]>;

/** The lists and the charts. Without the times of the last fetch, which move each minute: the rows are sent again only when one of them changed. */
export const useBoard = () => useResource("pr.dashboard", all, { select: board });
/** When the lists were fetched, and what went wrong. */
export const useStatus = () => useResource("pr.dashboard", all, { select: status });

const standing = [
  "pullRequest", "commit.sha", "commit.current", "commit.baseSha", "commit.checks", "commit.mergeable", "commit.mergeStatus",
  "commit.additions", "commit.deletions", "commit.changedFiles", "commit.commits.total", "commit.commits.more", "reviewers",
  "viewer", "defaultBranch", "merging", "mergeCommitSha", "mergedBy", "closedAt", "fetchedAt", "refreshing", "error",
] as const;
const written = ["body", "labels", "commit.commits.items", "comments", "reviewThreads"] as const;

export type Standing = Selected<PullRequestDetail, typeof standing[number]>;
export type Written = Selected<PullRequestDetail, typeof written[number]>;
export type Detail = Selected<PullRequestDetail, typeof standing[number] | typeof written[number]>;

/**
 * One pull request. The page shows the checks, the size and the mergeability of `commit`, so a
 * merge or a review from it names that commit. `pullRequest` can already have a newer head.
 *
 * Asked for in two parts, so that a check that ends does not send the conversations again. Either
 * part can fail alone: the texts can be too large to send while the rest is not. Then `detail` has
 * the rest with empty texts, and `missing` says why the texts are not there.
 */
export function useDetail(target: PullRequestTarget) {
  const now = useResource("pr.detail", target, { select: standing });
  const texts = useResource("pr.detail", target, { select: written });
  return useMemo(() => detailState(now, texts), [now.data, now.error, now.loading, texts.data, texts.error, texts.code]);
}
