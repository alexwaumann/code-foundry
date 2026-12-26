/** What the two pages ask the app for: the fields they show, and the types of what they get. */
import { useMemo } from "react";
import { detailState } from "./detail.js";
import { useResource, type PullRequestDetail, type PullRequestList, type PullRequestTarget, type Selected, type Work } from "@cf/view";

/** A row's fields, each written whole from items: the check of what a page reads matches whole paths. */
const row = [
  "items.repo", "items.number", "items.title", "items.author.login", "items.state", "items.draft", "items.partial", "items.head.branch",
  "items.head.sha", "items.checks", "items.mergeable", "items.mergeStatus", "items.status", "items.needs", "items.review",
  "items.commentCount", "items.reviewCount", "items.additions", "items.deletions", "items.updatedAt", "items.mergedAt",
] as const;
/** Each list of the page is one pr.list: the app's copy of the polls, which asks GitHub for nothing. */
const lists = {
  authored: { relation: "authored" }, reviewRequested: { relation: "review-requested" }, reviewed: { relation: "reviewed" },
  recentlyMerged: { relation: "merged" }, projectOpen: { relation: "project", state: "open" }, projectMerged: { relation: "project", state: "merged" },
} as const;
const list = [...row, "total", "searchUrl"] as const;
/** What is the user's and not one list's, which the user's own list brings along. */
const account = ["account.login", "trackedRepos", "stats.months"] as const;
const status = ["disabled", "authenticated", "error", "stats.error", "fetchedAt"] as const;
const projectsStatus = ["error", "fetchedAt"] as const;

type List = Selected<PullRequestList, typeof list[number]>;
type Account = Selected<PullRequestList, typeof account[number]>;
export type Board = Record<keyof typeof lists, List> & Account;
export type BoardPullRequest = List["items"][number];
export type Status = Selected<PullRequestList, typeof status[number]> & { projectsError?: string; projectsFetchedAt?: string };

/** The lists and the charts. Without the times of the last fetch, which move each minute: the rows are sent again only when one of them changed. */
export function useBoard(): { data?: Board; error?: string } {
  const authored = useResource("pr.list", lists.authored, { select: [...list, ...account] });
  const reviewRequested = useResource("pr.list", lists.reviewRequested, { select: list });
  const reviewed = useResource("pr.list", lists.reviewed, { select: list });
  const recentlyMerged = useResource("pr.list", lists.recentlyMerged, { select: list });
  const projectOpen = useResource("pr.list", lists.projectOpen, { select: list });
  const projectMerged = useResource("pr.list", lists.projectMerged, { select: list });
  const all = [authored, reviewRequested, reviewed, recentlyMerged, projectOpen, projectMerged];
  return useMemo(() => {
    const error = all.find(r => r.error)?.error;
    if (!authored.data || !reviewRequested.data || !reviewed.data || !recentlyMerged.data || !projectOpen.data || !projectMerged.data) return { error };
    const { account, trackedRepos, stats, ...mine } = authored.data;
    return {
      error, data: {
        authored: mine, reviewRequested: reviewRequested.data, reviewed: reviewed.data, recentlyMerged: recentlyMerged.data,
        projectOpen: projectOpen.data, projectMerged: projectMerged.data, account, trackedRepos, stats,
      },
    };
  }, all.flatMap(r => [r.data, r.error]));
}

/** When the lists were fetched, and what went wrong. */
export function useStatus(): { data?: Status; error?: string } {
  const mine = useResource("pr.list", lists.authored, { select: status });
  const projects = useResource("pr.list", lists.projectOpen, { select: projectsStatus });
  return useMemo(() => ({
    error: mine.error ?? projects.error,
    data: mine.data && { ...mine.data, projectsError: projects.data?.error, projectsFetchedAt: projects.data?.fetchedAt },
  }), [mine.data, mine.error, projects.data, projects.error]);
}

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
  const now = useResource("pr.get", target, { select: standing });
  const texts = useResource("pr.get", target, { select: written });
  return useMemo(() => detailState(now, texts), [now.data, now.error, now.loading, texts.data, texts.error, texts.code]);
}

/**
 * Where the tasks about the pull request go for this tab's thread (pr.get's work): undefined until
 * the app answers, which it does from memory, asking GitHub for nothing. A read of its own, so that
 * a thread that links the pull request does not send the rest again.
 */
export function useWork(target: PullRequestTarget): Work | undefined {
  return useResource("pr.get", target, workRead).data?.work;
}

/**
 * The pull request's row, which the app has from its lists or the last read: what the tab shows
 * while the rest is on its way. The same read as useWork, which brings the row along.
 */
export function useRow(target: PullRequestTarget) {
  return useResource("pr.get", target, workRead).data?.pullRequest;
}
const workRead = { select: ["pullRequest", "work"] } as const;
