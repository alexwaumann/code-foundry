import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { PullRequestView } from "@/api/gh";
import { branchPullRequestsResource, DASHBOARD_KEY, dashboardResource } from "@/stores/gh";
import { isProjectOnly, pullRequestAt, pullRequestKey, usePullRequestsStore } from "@/stores/pullRequests";
import { useThreadsStore } from "@/stores/threads";
import { linkedPrState, type LinkedPrFact } from "./linkedPrTag";

/**
 * Keeps the viewer's dashboard read while the sidebar is mounted: the Pull Requests row's
 * needs-review count and the linked PR tags' main source of state. One watch for both
 * (the dashboard is the daemon's last poll, re-read only when it changed, and the PRs page
 * shares the key); nothing is fetched per row. It selects nothing, so it never re-renders
 * its caller.
 */
export function useSidebarDashboard(): void {
  useEffect(() => dashboardResource.watch(DASHBOARD_KEY), []);
}

/** Newest linked first: the stored first-seen order reversed. */
function newestFirst<T>(links: readonly T[]): T[] {
  return [...links].reverse();
}

/** The thread's linked pull requests' keys (pullRequestKey), newest first. */
export function useLinkKeys(id: string): string[] {
  return useThreadsStore(useShallow((s) => newestFirst((s.byId[id]?.linkedPullRequests ?? []).map((l) => pullRequestKey(l.slug, l.number)))));
}

const numberOf = (key: string): number => Number(key.slice(key.lastIndexOf("#") + 1));

/**
 * For each linked pull request, whether the daemon polls it without being asked: it is in one
 * of the viewer's dashboard lists, or in the list of a branch that a view watches. The others
 * need their own detail watched to stay current. The project-wide lists do not count: they are
 * polled only while the Pull Requests page or a picker is open. `keys` must be stable between renders.
 */
export function usePolledPullRequests(keys: readonly string[]): boolean[] {
  const read = usePullRequestsStore(
    useShallow((s) =>
      keys.map((k) => {
        const pr = pullRequestAt(s, k);
        return pr && !pr.partial ? pullRequestKey(pr.repoSlug, pr.number) : null;
      }),
    ),
  );
  const mine = dashboardResource.store(
    useShallow((s) => {
      const d = s.entries[DASHBOARD_KEY]?.data;
      return read.map((k) => k !== null && d != null && [d.authored, d.reviewRequested, d.reviewed, d.recentlyMerged].some((l) => l.includes(k)));
    }),
  );
  const branch = branchPullRequestsResource.store(
    useShallow((s) => {
      const lists = branchPullRequestsResource.watched().flatMap((b) => s.entries[b]?.data?.pullRequests ?? []);
      return read.map((k) => k !== null && lists.includes(k));
    }),
  );
  return useMemo(() => read.map((_, i) => mine[i] === true || branch[i] === true), [read, mine, branch]);
}

/**
 * What the window has of each linked pull request, without reading anything; null for one
 * that nothing has read whole. One that only the project-wide lists name is null too, whether
 * or not those are polled now: the tag would lose it again when the Pull Requests page shuts.
 * `keys` must be stable between renders.
 */
export function useLinkedPrViews(keys: readonly string[]): (PullRequestView | null)[] {
  return usePullRequestsStore(
    useShallow((s) =>
      keys.map((k) => {
        const pr = pullRequestAt(s, k);
        return pr && !pr.partial && !isProjectOnly(s, k) ? pr : null;
      }),
    ),
  );
}

/** The tag's and the sidebar card's facts on each linked pull request (useLinkedPrViews). */
export function useLinkedPrFacts(keys: readonly string[]): LinkedPrFact[] {
  const views = useLinkedPrViews(keys);
  return keys.map((k, i) => {
    const pr = views[i] ?? null;
    return { number: numberOf(k), state: linkedPrState(pr), title: pr?.title ?? "" };
  });
}
