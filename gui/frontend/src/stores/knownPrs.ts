import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { DashboardView, PullRequestView } from "@/api/gh";
import { bestRead, knownPullRequests, prKey, type KnownPr, type LinkedPrRef } from "@/lib/knownPrs";
import { branchPullRequestsResource, DASHBOARD_KEY, dashboardResource, isProjectsWatched, pullRequestDetailResource, watchProjects } from "./gh";
import { prefetchPullRequest } from "./prPrefetch";
import { useThreadsStore } from "./threads";

/**
 * The one list of pull requests the GUI knows (lib/knownPrs.ts,
 * docs/notes/known-pull-requests.md): what every picker reads (the composer's `#`, a pull
 * request tag's tooltip, the Go to Pull Request page), so none of them can disagree with
 * the Pull Requests page or a thread's linked PR tag.
 */

const SEP = "\u0001";
const NO_LISTS: readonly (readonly PullRequestView[])[] = [];
const NO_ROWS: readonly PullRequestView[] = [];
const NO_LINKS: readonly string[] = [];

/** The dashboard's lists: the viewer's four, then the project-wide two when `projects`. */
function dashboardLists(d: DashboardView | null | undefined, projects: boolean): readonly (readonly PullRequestView[])[] {
  if (!d) return NO_LISTS;
  const mine = [d.authored, d.reviewRequested, d.reviewed, d.recentlyMerged];
  return projects ? [...mine, d.projectOpen.pullRequests, d.projectMerged.pullRequests] : mine;
}

/** Every cached branch list's pull requests (stable arrays: the store's own). */
const branchLists = (s: ReturnType<typeof branchPullRequestsResource.store.getState>): (readonly PullRequestView[])[] =>
  Object.values(s.entries).flatMap((e) => (e.data ? [e.data.pullRequests] : []));

/** Every cached detail's pull request, as one-row lists (the store's own objects). */
const detailRows = (s: ReturnType<typeof pullRequestDetailResource.store.getState>): PullRequestView[] =>
  Object.values(s.entries).flatMap((e) => (e.data ? [e.data.pullRequest] : []));

export interface KnownPullRequests {
  /** Each pull request once, with its freshest read (lib/knownPrs KnownPr); empty while not watching. */
  list: readonly KnownPr[];
  /** The dashboard's first read has settled (data or an error): until then a picker shows no card. */
  loaded: boolean;
}

const NOT_WATCHING: KnownPullRequests = { list: [], loaded: false };

/**
 * Every pull request the GUI knows, while `watch`: the viewer's four dashboard lists, the
 * project-wide lists (open and merged this week in every tracked repository), every cached
 * branch list, every cached detail, and every thread's linked pull requests; each once,
 * the freshest read winning (lib/knownPrs betterRead), a linked one nothing has read
 * kept without a read. Every repository: a picker ranks the draft's own first.
 *
 * Watching holds the dashboard's watch and the project-wide lists' lease
 * (stores/gh watchProjects, as the Pull Requests page does while mounted), so those lists
 * are present and kept fresh; nothing else is polled. Not watching, it selects nothing and
 * returns an empty list: hold it only while the picker is open.
 */
export function useKnownPullRequests(watch: boolean): KnownPullRequests {
  useEffect(() => {
    if (!watch) return undefined;
    // The lease first: a dashboard read the watch starts then already renews it.
    const releaseProjects = watchProjects();
    const release = dashboardResource.watch(DASHBOARD_KEY);
    return () => {
      release();
      releaseProjects();
    };
  }, [watch]);
  const entry = dashboardResource.store((s) => (watch ? (s.entries[DASHBOARD_KEY] ?? null) : null));
  const branches = branchPullRequestsResource.store(useShallow((s) => (watch ? branchLists(s) : NO_LISTS)));
  const details = pullRequestDetailResource.store(useShallow((s) => (watch ? detailRows(s) : NO_ROWS)));
  // Primitive strings: a thread update that leaves its links alone re-renders nothing.
  const links = useThreadsStore(
    useShallow((s) => (watch ? Object.values(s.byId).flatMap((t) => t.linkedPullRequests.map((l) => [l.slug, String(l.number), l.url].join(SEP))) : NO_LINKS)),
  );
  const data = entry?.data ?? null;
  const loaded = entry !== null && (entry.data !== null || entry.error !== null);
  return useMemo(() => {
    if (!watch) return NOT_WATCHING;
    const linked = links.map((l): LinkedPrRef => {
      const [slug = "", n = "0", url = ""] = l.split(SEP);
      return { slug, number: Number(n), url };
    });
    // The project lists are read only while the lease is held (here, always): otherwise
    // they may be frozen at an earlier visit's (docs/notes/perf-gh-gate-poll-projects.md).
    return { list: knownPullRequests([details, ...dashboardLists(data, true), ...branches], linked), loaded };
  }, [watch, data, branches, details, links, loaded]);
}

/**
 * The freshest read of one pull request in the same caches (a tag's tooltip), without
 * building the whole list: its cached detail, the dashboard's lists and every cached branch
 * list; null when none has it. Watches the dashboard (the key every reader shares) but not
 * the project-wide lease: their lists count only while some view holds it, since a list
 * frozen at an earlier visit could name a merged pull request open.
 */
export function useKnownPullRequest(slug: string, number: number): PullRequestView | null {
  const key = prKey(slug, number);
  useEffect(() => dashboardResource.watch(DASHBOARD_KEY), []);
  const detail = pullRequestDetailResource.store((s) => s.entries[key]?.data?.pullRequest ?? null);
  const dashboard = dashboardResource.store((s) => bestRead(dashboardLists(s.entries[DASHBOARD_KEY]?.data, isProjectsWatched()), key));
  const branch = branchPullRequestsResource.store((s) => bestRead(branchLists(s), key));
  return bestRead([[detail, dashboard, branch].filter((p): p is PullRequestView => p !== null)], key);
}

/**
 * Reads the detail of each listed pull request with no title yet (a linked one nothing has
 * read, a partial poll row), so its row gains a title and state while the card is open. A
 * one-off read each, within the hover prefetch's caps and backoff (stores/prPrefetch.ts); no
 * polling: the read is not kept alive.
 */
export function useReadUntitled(rows: readonly KnownPr[]): void {
  const keys = rows.filter((k) => !k.pr?.title).map((k) => k.key).join(" ");
  useEffect(() => {
    if (keys === "") return;
    for (const key of keys.split(" ")) prefetchPullRequest(key);
  }, [keys]);
}
