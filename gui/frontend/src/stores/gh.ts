import { Code, ConnectError } from "@connectrpc/connect";
import { notify } from "@/lib/notify";
import { useMemo } from "react";
import { create } from "zustand";
import { invokeCommand } from "@/api/command";
import {
  getBranchesPullRequests,
  getBranchPullRequests,
  getDashboard,
  getPullRequestDetail,
  getRepoActivity,
  getViewer,
  type BranchPullRequestsBatchEntry,
  type BranchPullRequestsView,
  type CheckRollupView,
  type DashboardView,
  type GhEventView,
  type ProjectPullRequestsView,
  type PullRequestDetailView,
  type PullRequestView,
} from "@/api/gh";
import { errorMessage, isPageVisible, onBecameVisible } from "@/api/stream";
import { getUiContext } from "./context";
import { isProjectOnly, pullRequestAt, pullRequestKey, pullRequestsAt, sweepPullRequests, takePullRequests, usePullRequest, usePullRequestsOf, usePullRequestsStore } from "./pullRequests";
import { createResource, useResource, type Resource } from "./resource";

/**
 * GitHub views fed by GhService unary reads. The daemon polls GitHub and announces a
 * change only when its data changed; these re-read its cache then, and only for what is
 * on screen. "updated Ns ago" comes from the polled event instead (usePollStore), so a
 * poll that changed nothing costs the GUI no reads.
 */

interface PollState {
  /** When the daemon's last successful poll finished; null before the first event or poll. */
  fetchedAtMs: number | null;
  /** The last poll's error; "" when it succeeded. */
  lastError: string;
  /** Whether a polled event arrived since the stream (re)connected. */
  known: boolean;
  /** When the project-wide lists (the Pull Requests page's) were last fetched, from the same polled event; null if never. */
  projectsFetchedAtMs: number | null;
  /** Their last fetch's error; "" when it succeeded. */
  projectsLastError: string;
}

export const usePollStore = create<PollState>()(() => ({ fetchedAtMs: null, lastError: "", known: false, projectsFetchedAtMs: null, projectsLastError: "" }));

export interface Freshness {
  fetchedAtMs: number | null;
  lastError: string;
}

/**
 * Freshness of data the poll covers: once a polled event arrived, its time is the
 * answer. Every successful poll confirms the data (it would have been re-read had it
 * changed), and the daemon sends the data events of a poll before its polled event.
 */
export function pollFreshness(poll: Pick<PollState, "fetchedAtMs" | "lastError" | "known">, fetchedAtMs: number | null, lastError: string): Freshness {
  if (!poll.known) return { fetchedAtMs, lastError };
  return { fetchedAtMs: poll.fetchedAtMs ?? fetchedAtMs, lastError: poll.lastError || lastError };
}

/** pollFreshness for data the poll covers (polled: true); otherwise the data's own. */
export function useFreshness(fetchedAtMs: number | null, lastError: string, polled: boolean): Freshness {
  const pollAt = usePollStore((s) => s.fetchedAtMs);
  const pollErr = usePollStore((s) => s.lastError);
  const known = usePollStore((s) => s.known);
  return polled ? pollFreshness({ fetchedAtMs: pollAt, lastError: pollErr, known }, fetchedAtMs, lastError) : { fetchedAtMs, lastError };
}

/**
 * useFreshness for the project-wide lists (DashboardView.projectOpen, projectMerged): the
 * polled event's projects fetch time and error once one arrived, else the dashboard's.
 */
export function useProjectsFreshness(fetchedAtMs: number | null, lastError: string): Freshness {
  const pollAt = usePollStore((s) => s.projectsFetchedAtMs);
  const pollErr = usePollStore((s) => s.projectsLastError);
  const known = usePollStore((s) => s.known);
  return pollFreshness({ fetchedAtMs: pollAt, lastError: pollErr, known }, fetchedAtMs, lastError);
}

/** The one key of viewerResource. */
export const VIEWER_KEY = "viewer";

/** Key: VIEWER_KEY. The authenticated GitHub user (GhService.GetViewer, the daemon's snapshot). */
export const viewerResource = createResource((_key, signal) => getViewer(undefined, signal));

/** The viewer's GitHub login while mounted; "" until known (or when gh is not authenticated). */
export function useViewerLogin(): string {
  return useResource(viewerResource, VIEWER_KEY)?.data?.login ?? "";
}

/**
 * The one key of dashboardResource. Every reader (the Pull Requests page, the sidebar's
 * count and linked PR tags, the composer's `#`, the pages bridge) shares it, so the GUI
 * holds one watch and makes one read per dashboard change.
 */
export const DASHBOARD_KEY = "all";

/**
 * How often the Pull Requests page renews its daemon-side project-list watch lease
 * (the daemon keeps PollProjects active for 10 minutes after the last GetDashboard
 * with watch_projects: true). Only while the window is visible: see watchProjects.
 */
export const PROJECTS_WATCH_KEEPALIVE_MS = 5 * 60_000;

let projectsWatchers = 0;
let projectsTimer: ReturnType<typeof setInterval> | null = null;
let stopProjectsVisible: (() => void) | null = null;
/** A renewal fell while the window was hidden, so the lease may lapse: becoming visible renews it. */
let projectsRenewalMissed = false;

/** Whether a mounted Pull Requests page is keeping Snapshot.Projects live. */
export const isProjectsWatched = (): boolean => projectsWatchers > 0;

/**
 * Whether a dashboard read renews the daemon's project-list lease: a view holds it and
 * the window is visible. A read made while hidden (the daemon's poll changed the
 * dashboard) is a plain one, or PollProjects publishing its own changes would keep its
 * lease alive with nobody looking.
 */
const renewsProjectsLease = (): boolean => projectsWatchers > 0 && isPageVisible();

/** A project-wide list as it is held: the keys of its pull requests. */
type ProjectList = Omit<ProjectPullRequestsView, "pullRequests"> & { pullRequests: readonly string[] };

const MINE = ["authored", "reviewRequested", "reviewed", "recentlyMerged"] as const;

/**
 * The dashboard as it is held: each list is the keys of its pull requests, in its order, and
 * stores/pullRequests.ts has them. useDashboard joins the two.
 */
export type DashboardLists = Omit<DashboardView, (typeof MINE)[number] | "projectOpen" | "projectMerged"> &
  Record<(typeof MINE)[number], readonly string[]> & { projectOpen: ProjectList; projectMerged: ProjectList };

const keepProjectList = (l: ProjectPullRequestsView): ProjectList => ({ ...l, pullRequests: takePullRequests(l.pullRequests) });

/** Key: DASHBOARD_KEY. The viewer's pull request lists in every repository (GhService.GetDashboard). */
export const dashboardResource = createResource((_key, signal) => getDashboard(undefined, signal, { watchProjects: renewsProjectsLease() }), {
  keep: (_key, d): DashboardLists => ({
    ...d,
    authored: takePullRequests(d.authored),
    reviewRequested: takePullRequests(d.reviewRequested),
    reviewed: takePullRequests(d.reviewed),
    recentlyMerged: takePullRequests(d.recentlyMerged),
    projectOpen: keepProjectList(d.projectOpen),
    projectMerged: keepProjectList(d.projectMerged),
  }),
});

/** Renews the lease now (one dashboard read), or notes the renewal missed while the window is hidden. */
function renewProjectsLease(): void {
  if (!isPageVisible()) {
    projectsRenewalMissed = true;
    return;
  }
  if (dashboardResource.watched().includes(DASHBOARD_KEY)) {
    dashboardResource.invalidate(DASHBOARD_KEY);
  }
}

/** (Re)starts the keepalive: the next renewal is a full period from now. */
function startProjectsKeepalive(): void {
  if (projectsTimer !== null) clearInterval(projectsTimer);
  projectsTimer = setInterval(renewProjectsLease, PROJECTS_WATCH_KEEPALIVE_MS);
}

/**
 * Declares active Pull Requests page interest in Snapshot.Projects. While held and the
 * window is visible, dashboardResource sends watch_projects: true and renews the
 * daemon's 10-minute lease every 5 minutes. While hidden it renews nothing, so the lease
 * lapses on its own and the daemon stops PollProjects; on becoming visible again after a
 * missed renewal it renews at once (one read) and restarts the period. A hide with no
 * renewal due in it sends nothing, and any number of flips sends at most one read per
 * missed renewal.
 */
export function watchProjects(): () => void {
  projectsWatchers++;
  if (projectsWatchers === 1) {
    projectsRenewalMissed = false;
    renewProjectsLease();
    startProjectsKeepalive();
    stopProjectsVisible = onBecameVisible(() => {
      if (!projectsRenewalMissed) return;
      projectsRenewalMissed = false;
      renewProjectsLease();
      startProjectsKeepalive();
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    projectsWatchers = Math.max(0, projectsWatchers - 1);
    if (projectsWatchers === 0) {
      if (projectsTimer !== null) clearInterval(projectsTimer);
      projectsTimer = null;
      stopProjectsVisible?.();
      stopProjectsVisible = null;
      projectsRenewalMissed = false;
    }
  };
}

const SEP = "\u0000";

/**
 * Key: repoActivityKey, the project and its repository's slug, lower case (the daemon's). Its
 * default branch checks, read from the daemon's copy (it polls every tracked repository's) as
 * project.list gives them; re-read on repo_activity_updated of that slug. Watched by the Default
 * branch cells (the Projects index's rows, a project page's title) while shown.
 */
export const repoActivityResource = createResource((key, signal) => getRepoActivity(key.split(SEP)[0] ?? "", undefined, signal));
export const repoActivityKey = (projectId: string, slug: string): string => `${projectId}${SEP}${slug}`;

export { pullRequestKey };

/**
 * One pull request as the window has it, while mounted; null when nothing has read it, or when
 * only the project-wide lists name it and nobody holds their lease: those may be from an
 * earlier visit, and could call a merged pull request open.
 */
export function useKnownPullRequest(key: string | null): PullRequestView | null {
  return usePullRequestsStore((s) => (key === null || (isProjectOnly(s, key) && !isProjectsWatched()) ? null : pullRequestAt(s, key)));
}

export const branchKey = (slug: string, head: string): string => `${slug}${SEP}${head}`;

interface PendingBranchRead {
  key: string;
  slug: string;
  head: string;
  signal: AbortSignal;
  resolve: (v: BranchPullRequestsView) => void;
  reject: (err: unknown) => void;
  onAbort: () => void;
  aborted: boolean;
}

const pendingBranchReads: PendingBranchRead[] = [];
let branchFlushScheduled = false;

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

function flushBranchReads(): void {
  branchFlushScheduled = false;
  const raw = pendingBranchReads.splice(0).filter((item) => !item.aborted && !item.signal.aborted);
  if (raw.length === 0) return;

  const groups = new Map<string, { slug: string; head: string; waiters: PendingBranchRead[] }>();
  for (const item of raw) {
    const g = groups.get(item.key);
    if (g) g.waiters.push(item);
    else groups.set(item.key, { slug: item.slug, head: item.head, waiters: [item] });
  }
  const unique = [...groups.values()];
  const batchCtl = new AbortController();

  const detachListeners = () => {
    for (const item of raw) item.signal.removeEventListener("abort", item.onAbort);
  };
  for (const item of raw) {
    item.signal.removeEventListener("abort", item.onAbort);
    item.onAbort = () => {
      if (item.aborted) return;
      item.aborted = true;
      item.reject(abortError());
      if (raw.every((w) => w.aborted || w.signal.aborted)) batchCtl.abort();
    };
    item.signal.addEventListener("abort", item.onAbort, { once: true });
  }

  const single = unique.length === 1 ? unique[0] : undefined;
  const req: Promise<BranchPullRequestsBatchEntry[]> = single
    ? getBranchPullRequests(single.slug, single.head, undefined, batchCtl.signal).then((v) => [{ ...v, repoSlug: single.slug, headRef: single.head }])
    : getBranchesPullRequests(
        unique.map((u) => ({ repoSlug: u.slug, headRef: u.head })),
        undefined,
        batchCtl.signal,
      );

  const settleGroup = (group: { slug: string; head: string; waiters: PendingBranchRead[] }, entry: BranchPullRequestsView | undefined) => {
    for (const w of group.waiters) {
      if (w.aborted || w.signal.aborted) continue;
      if (entry) w.resolve(entry);
      else w.reject(new Error(`missing branch pull requests entry for ${group.slug}@${group.head}`));
    }
  };

  void req
    .then((entries) => {
      const keyed = entries.every((e) => e.repoSlug !== undefined && e.headRef !== undefined);
      const byKey = keyed ? new Map(entries.map((e) => [branchKey((e.repoSlug ?? "").toLowerCase(), e.headRef ?? ""), e])) : null;
      for (let i = 0; i < unique.length; i++) {
        const group = unique[i];
        if (!group) continue;
        const entry = byKey ? byKey.get(branchKey(group.slug.toLowerCase(), group.head)) : entries[i];
        settleGroup(group, entry);
      }
    })
    .catch((err: unknown) => {
      // If one bad key caused InvalidArgument for the whole batch, isolate the bad key by
      // falling back to individual reads so sibling branches still load cleanly.
      if (!single && err instanceof ConnectError && err.code === Code.InvalidArgument && !batchCtl.signal.aborted) {
        return Promise.all(
          unique.map((group) =>
            getBranchPullRequests(group.slug, group.head, undefined, batchCtl.signal)
              .then((v) => {
                settleGroup(group, v);
              })
              .catch((singleErr: unknown) => {
                for (const w of group.waiters) {
                  if (!w.aborted && !w.signal.aborted) w.reject(singleErr);
                }
              }),
          ),
        );
      }
      for (const w of raw) {
        if (!w.aborted && !w.signal.aborted) w.reject(err);
      }
      return undefined;
    })
    .finally(detachListeners);
}

/**
 * Loads one branch's pull requests, coalescing concurrent reads queued in the same
 * microtask into one GetBranchesPullRequests RPC (single-branch loads keep using
 * GetBranchPullRequests).
 */
export function loadBranchPullRequests(key: string, signal: AbortSignal): Promise<BranchPullRequestsView> {
  if (signal.aborted) return Promise.reject(abortError());
  const [slug = "", head = ""] = key.split(SEP);
  return new Promise<BranchPullRequestsView>((resolve, reject) => {
    const item: PendingBranchRead = {
      key,
      slug,
      head,
      signal,
      resolve,
      reject,
      aborted: false,
      onAbort: () => {
        if (item.aborted) return;
        item.aborted = true;
        const idx = pendingBranchReads.indexOf(item);
        if (idx >= 0) pendingBranchReads.splice(idx, 1);
        reject(abortError());
      },
    };
    signal.addEventListener("abort", item.onAbort, { once: true });
    pendingBranchReads.push(item);
    if (!branchFlushScheduled) {
      branchFlushScheduled = true;
      queueMicrotask(flushBranchReads);
    }
  });
}

/** A branch's pull requests as they are held: their keys, in the daemon's order. */
export type BranchPullRequests = Omit<BranchPullRequestsView, "pullRequests"> & { pullRequests: readonly string[] };

/** How many branches' lists and how many details stay that nobody shows. */
const MAX_IDLE = 200;

/**
 * Key: branchKey(slug, head). Re-read every 5 minutes while shown: the daemon keeps a
 * branch polled for 10 minutes after the last GetBranchPullRequests / GetBranchesPullRequests.
 */
export const branchPullRequestsResource = createResource(loadBranchPullRequests, {
  keepAliveMs: 5 * 60_000,
  maxIdle: MAX_IDLE,
  keep: (key, b): BranchPullRequests => {
    const slug = key.split(SEP)[0] ?? "";
    return { ...b, pullRequests: takePullRequests(b.pullRequests.map((p) => (p.repoSlug === "" ? { ...p, repoSlug: slug } : p))) };
  },
});

function parsePullRequestKey(key: string): [string, number] {
  const i = key.lastIndexOf("#");
  return [key.slice(0, i), Number(key.slice(i + 1))];
}

/**
 * How often an open detail is re-read: the daemon's default poll interval
 * (github.poll_interval_seconds). Every read answers from the daemon's copy; once that is
 * older than the poll interval the read also starts a fetch behind it. That keeps a PR the
 * poll does not cover (not on a dashboard or watched branch, so no
 * pull_request_detail_updated of its own) from going stale.
 */
export const PULL_REQUEST_DETAIL_KEEPALIVE_MS = 60_000;

/** What a pull request has of its head commit: as the daemon splits it (pr_record.go keepCommit). */
type OfCommit = Pick<PullRequestView, "updatedAtMs" | "headSha" | "baseSha" | "checks" | "mergeable" | "mergeState" | "additions" | "deletions" | "changedFiles">;
const ofCommit = ({ updatedAtMs, headSha, baseSha, checks, mergeable, mergeState, additions, deletions, changedFiles }: PullRequestView): OfCommit => ({
  updatedAtMs, headSha, baseSha, checks, mergeable, mergeState, additions, deletions, changedFiles,
});

/**
 * A detail as it is held: what only a detail has. `key` is its pull request in
 * stores/pullRequests.ts, `own` what that had of its head commit when the rest was read. A view
 * of them all goes through usePullRequestDetail.
 */
export type PullRequestRest = Omit<PullRequestDetailView, "pullRequest" | "checksBehind"> & {
  key: string;
  own: OfCommit;
  /** The rollup that `checks` lists the runs of; null until the daemon gave a copy that was current. */
  listed: CheckRollupView | null;
};

/** Whether two rollups are equal (always the same fields, in the same order). */
const sameRollup = (a: CheckRollupView, b: CheckRollupView): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Key: pullRequestKey(slug, number). The daemon answers with any copy it has, marked
 * refreshing when it is not current, and announces (pull_request_detail_updated) when a poll
 * sees the PR move, a write lands, or that fetch ended; the re-read replaces the data in
 * place. A read waits for GitHub only with no copy, and right after a write made here. A
 * read the last watcher lets go of is aborted, and the daemon then drops it from its queue if
 * it has not started: the pull request someone flew past must not hold up the one they
 * stopped on. So a read with nobody showing it goes through readOnce, never `watch(key)()`.
 */
export const pullRequestDetailResource: Resource<PullRequestRest, PullRequestDetailView> = createResource(
  (key, signal) => {
    const [slug, number] = parsePullRequestKey(key);
    return getPullRequestDetail(slug, number, false, undefined, signal);
  },
  {
    keepAliveMs: PULL_REQUEST_DETAIL_KEEPALIVE_MS,
    abortOnRelease: true,
    maxIdle: MAX_IDLE,
    keep: (key, { pullRequest, checksBehind: _behind, ...rest }): PullRequestRest => {
      const [repoSlug, number] = parsePullRequestKey(key);
      const pr = pullRequest.repoSlug === "" ? { ...pullRequest, repoSlug, number } : pullRequest;
      // A copy that is being refreshed has the pull request as it is now, and may have the list from before.
      const listed = rest.refreshing ? (pullRequestDetailResource.store.getState().entries[key]?.data?.listed ?? null) : pr.checks;
      return { ...rest, key: takePullRequests([pr], key)[0] ?? key, own: ofCommit(pr), listed };
    },
  },
);

/**
 * Drops the pull requests that nothing here names any more. A detail names its own from the
 * moment it is asked for, so a row that leaves its list meanwhile still seeds its page.
 */
function sweep(): void {
  const held: string[] = [];
  const projects: string[] = [];
  const asked: string[] = [];
  for (const { data } of Object.values(dashboardResource.store.getState().entries)) {
    if (!data) continue;
    for (const l of MINE) held.push(...data[l]);
    projects.push(...data.projectOpen.pullRequests, ...data.projectMerged.pullRequests);
  }
  for (const { data } of Object.values(branchPullRequestsResource.store.getState().entries)) if (data) held.push(...data.pullRequests);
  for (const [key, { data }] of Object.entries(pullRequestDetailResource.store.getState().entries)) {
    if (data) held.push(data.key);
    else asked.push(key);
  }
  sweepPullRequests({ held, projects, asked });
}
// Before any view subscribes, so a view never renders between a change and its sweep.
dashboardResource.store.subscribe(sweep);
branchPullRequestsResource.store.subscribe(sweep);
pullRequestDetailResource.store.subscribe(sweep);

const details = new WeakMap<PullRequestRest, { pr: PullRequestView; d: PullRequestDetailView }>();

/**
 * A detail with its pull request. When that has another head than the rest is of, a push that
 * the lists have first, the detail keeps its own with what belongs to it: a merge or a review
 * names the commit whose checks and commits are on screen. It is refreshing then, until the
 * read that the daemon announces. When only the checks moved, their counts are the rollup's
 * until then (checksBehind). The same object until either half changes.
 */
function joinDetail(rest: PullRequestRest | null | undefined, pr: PullRequestView | null): PullRequestDetailView | null {
  if (!rest || !pr) return null;
  const was = details.get(rest);
  if (was?.pr === pr) return was.d;
  const { key: _key, own, listed, ...contents } = rest;
  const behind = own.headSha !== "" && pr.headSha !== own.headSha;
  const pullRequest = behind ? { ...pr, ...own } : pr;
  const d = { ...contents, pullRequest, checksBehind: listed !== null && !sameRollup(listed, pullRequest.checks), refreshing: rest.refreshing || behind };
  details.set(rest, { pr, d });
  return d;
}

/** key's detail as it is now, if it was read (pullRequestDetailResource); null otherwise. */
export function pullRequestDetail(key: string): PullRequestDetailView | null {
  const rest = pullRequestDetailResource.store.getState().entries[key]?.data;
  return joinDetail(rest, rest ? pullRequestAt(usePullRequestsStore.getState(), rest.key) : null);
}

/** pullRequestDetail while mounted. It does not watch the key: the view that shows the detail does. */
export function usePullRequestDetail(key: string | null): PullRequestDetailView | null {
  const rest = pullRequestDetailResource.store((s) => (key === null ? null : (s.entries[key]?.data ?? null)));
  return joinDetail(rest, usePullRequest(rest?.key ?? null));
}

/** Calls cb after every change that pullRequestDetail may show. */
export function onPullRequestDetails(cb: () => void): () => void {
  const stops = [pullRequestDetailResource.store.subscribe(cb), usePullRequestsStore.subscribe(cb)];
  return () => {
    for (const stop of stops) stop();
  };
}

/** Every pull request of the dashboard's lists, each list's in its order. */
const dashboardKeys = (d: DashboardLists): string[] => [...MINE.flatMap((l) => d[l]), ...d.projectOpen.pullRequests, ...d.projectMerged.pullRequests];

/**
 * A list of open pull requests without those that were merged or closed since it was read:
 * the pull request's own change arrives before the list without it.
 */
export const stillOpen = (rows: PullRequestView[]): PullRequestView[] => rows.filter((pr) => pr.state !== "merged" && pr.state !== "closed");

function joinDashboard(d: DashboardLists, at: (keys: readonly string[]) => PullRequestView[]): DashboardView {
  return {
    ...d,
    authored: stillOpen(at(d.authored)),
    reviewRequested: stillOpen(at(d.reviewRequested)),
    reviewed: stillOpen(at(d.reviewed)),
    recentlyMerged: at(d.recentlyMerged),
    projectOpen: { ...d.projectOpen, pullRequests: stillOpen(at(d.projectOpen.pullRequests)) },
    projectMerged: { ...d.projectMerged, pullRequests: at(d.projectMerged.pullRequests) },
  };
}

/** The dashboard with its pull requests, as it is now; null before its first read. */
export function dashboard(): DashboardView | null {
  const d = dashboardResource.store.getState().entries[DASHBOARD_KEY]?.data;
  const s = usePullRequestsStore.getState();
  return d ? joinDashboard(d, (keys) => pullRequestsAt(s, keys)) : null;
}

/** dashboard while mounted: the same object until a list or one of its pull requests changes. It does not watch the key. */
export function useDashboard(): DashboardView | null {
  const d = dashboardResource.store((s) => s.entries[DASHBOARD_KEY]?.data ?? null);
  const at = usePullRequestsOf(useMemo(() => (d ? dashboardKeys(d) : null), [d]));
  return useMemo(() => (d ? joinDashboard(d, at) : null), [d, at]);
}

/**
 * Invalidates currently watched branch PR lists and PR details when EventService.Watch
 * reconnects with a full gh snapshot (could not resume via since_seq) or after a gh
 * source drop resync, so watched views refresh immediately instead of waiting 60s-5m.
 */
export function invalidateWatchedGhOnReconnect(): void {
  branchPullRequestsResource.invalidate(() => true);
  pullRequestDetailResource.invalidate(() => true);
}

/** Routes one gh notification to the views it affects. */
export function applyGhEvent(ev: GhEventView): void {
  switch (ev.kind) {
    case "polled":
      usePollStore.setState({ fetchedAtMs: ev.fetchedAtMs, lastError: ev.lastError, known: true, projectsFetchedAtMs: ev.projectsFetchedAtMs, projectsLastError: ev.projectsLastError });
      break;
    case "viewer":
    case "dashboard":
      if (ev.kind === "viewer") viewerResource.invalidate(VIEWER_KEY);
      dashboardResource.invalidate(() => true);
      break;
    case "repoActivity":
      repoActivityResource.invalidate((key) => key.endsWith(SEP + ev.repoSlug.toLowerCase()));
      break;
    case "branchPullRequests":
      branchPullRequestsResource.invalidate(branchKey(ev.repoSlug, ev.headRef));
      break;
    case "pullRequestDetail":
      pullRequestDetailResource.invalidate(pullRequestKey(ev.repoSlug, ev.number));
      break;
    case "pullRequestChanged":
      // The whole pull request, as every answer has it. Nothing here names another: no copy of it.
      if (pullRequestAt(usePullRequestsStore.getState(), pullRequestKey(ev.repoSlug, ev.number))) takePullRequests([ev.pullRequest]);
      break;
  }
}

/** Opens a link in the default browser through the registry (url.open). */
export async function openUrl(url: string): Promise<void> {
  if (!url) return;
  try {
    await invokeCommand("url.open", getUiContext(), { url });
  } catch (err) {
    notify({ level: "error", title: "Open in browser failed", description: errorMessage(err) });
  }
}
