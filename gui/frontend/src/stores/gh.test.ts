import { create } from "@bufbuild/protobuf";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GhEvent_PullRequestChangedSchema, GhEventSchema } from "@/gen/codefoundry/v1/gh_pb";
import { toGhEventView, type PullRequestView } from "@/api/gh";
import { dashboardView, detailView, pullRequestView } from "@/test/pullRequests";
import {
  applyGhEvent,
  branchKey,
  branchPullRequestsResource,
  dashboard,
  DASHBOARD_KEY,
  dashboardResource,
  invalidateWatchedGhOnReconnect,
  pollFreshness,
  pullRequestDetail,
  pullRequestDetailResource,
  pullRequestKey,
  useDashboard,
  useKnownPullRequest,
  usePollStore,
  watchProjects,
} from "./gh";
import { pullRequestsAt, usePullRequestsStore } from "./pullRequests";

describe("gh poll freshness", () => {
  afterEach(() => {
    usePollStore.setState({ fetchedAtMs: null, lastError: "", known: false, projectsFetchedAtMs: null, projectsLastError: "" });
  });

  it("uses the data's own time until a polled event arrives", () => {
    expect(pollFreshness(usePollStore.getState(), 1000, "x")).toEqual({ fetchedAtMs: 1000, lastError: "x" });
  });

  it("a later poll confirms unchanged data; its error wins", () => {
    applyGhEvent({ kind: "polled", fetchedAtMs: 5000, lastError: "", projectsFetchedAtMs: null, projectsLastError: "" });
    expect(pollFreshness(usePollStore.getState(), 1000, "")).toEqual({ fetchedAtMs: 5000, lastError: "" });
    applyGhEvent({ kind: "polled", fetchedAtMs: 5000, lastError: "rate limited", projectsFetchedAtMs: null, projectsLastError: "" });
    expect(pollFreshness(usePollStore.getState(), 1000, "")).toEqual({ fetchedAtMs: 5000, lastError: "rate limited" });
    // A failed poll keeps the last success's time.
    applyGhEvent({ kind: "polled", fetchedAtMs: 2000, lastError: "rate limited", projectsFetchedAtMs: null, projectsLastError: "" });
    expect(pollFreshness(usePollStore.getState(), 5000, "").fetchedAtMs).toBe(2000);
  });

  it("the polled event carries the project lists' fetch time and error too", () => {
    applyGhEvent({ kind: "polled", fetchedAtMs: 5000, lastError: "", projectsFetchedAtMs: 4000, projectsLastError: "search timed out" });
    expect(usePollStore.getState()).toMatchObject({ fetchedAtMs: 5000, projectsFetchedAtMs: 4000, projectsLastError: "search timed out" });
  });

  it("a daemon that never polled successfully keeps the data's time", () => {
    applyGhEvent({ kind: "polled", fetchedAtMs: null, lastError: "offline", projectsFetchedAtMs: null, projectsLastError: "" });
    expect(pollFreshness(usePollStore.getState(), 1000, "")).toEqual({ fetchedAtMs: 1000, lastError: "offline" });
  });
});

const KEY = pullRequestKey("acme/app", 42);
const BRANCH = branchKey("acme/app", "feat/x");
const pr = pullRequestView;

/** pull_request_changed as the daemon sends it: the whole pull request. */
const changed = (p: PullRequestView) => {
  applyGhEvent({ kind: "pullRequestChanged", repoSlug: p.repoSlug, number: p.number, headRef: p.headRef, pullRequest: p });
};
const branch = (...rows: PullRequestView[]) => {
  branchPullRequestsResource.set(BRANCH, { data: { pullRequests: rows, fetchedAtMs: 1000, lastError: "" } });
};
const held = () => Object.keys(usePullRequestsStore.getState().byKey).sort();

describe("the lists and details over the one copy of a pull request", () => {
  afterEach(() => {
    dashboardResource.store.setState({ entries: {} });
    branchPullRequestsResource.store.setState({ entries: {} });
    pullRequestDetailResource.store.setState({ entries: {} });
  });

  it("what any answer brings shows in all of them: the dashboard, the branch's list, the detail and the event", () => {
    const at = (revision: number, title: string) => pr({ revision, title, nodeId: "PR_42" });
    const other = pr({ number: 99, revision: 1 });
    const titles = () => [
      dashboard()?.authored[0]?.title,
      dashboard()?.projectOpen.pullRequests[0]?.title,
      pullRequestsAt(usePullRequestsStore.getState(), branchPullRequestsResource.store.getState().entries[BRANCH]?.data?.pullRequests ?? [])[0]?.title,
      pullRequestDetail(KEY)?.pullRequest.title,
    ];
    const dash = (p: PullRequestView) => {
      dashboardResource.set(DASHBOARD_KEY, { data: dashboardView({ authored: [p, other], projectOpen: { pullRequests: [p], totalCount: 1, searchUrl: "" } }) });
    };
    dash(at(1, "one"));
    branch(at(1, "one"));
    pullRequestDetailResource.set(KEY, { data: detailView(at(1, "one")) });
    expect(titles()).toEqual(["one", "one", "one", "one"]);
    changed(at(2, "two"));
    expect(titles()).toEqual(["two", "two", "two", "two"]);
    branch(at(3, "three"));
    expect(titles()).toEqual(["three", "three", "three", "three"]);
    pullRequestDetailResource.set(KEY, { data: detailView(at(4, "four")) });
    expect(titles()).toEqual(["four", "four", "four", "four"]);
    dash(at(5, "five"));
    expect(titles()).toEqual(["five", "five", "five", "five"]);
    expect(dashboard()?.authored[1]).toBe(other);
  });

  it("the user's own merge stays, whichever answer from before it lands after", () => {
    const open = pr({ revision: 7 });
    branch(open);
    // pr.merge returned, and the detail was read again.
    pullRequestDetailResource.set(KEY, { data: detailView(pr({ revision: 8, state: "merged" })) });
    branch(open);
    changed(open);
    dashboardResource.set(DASHBOARD_KEY, { data: dashboardView({ authored: [open] }) });
    expect(pullRequestDetail(KEY)?.pullRequest.state).toBe("merged");
    expect(dashboard()?.authored).toEqual([]); // an open list, until it is read without it
    // GitHub had it otherwise after all: the daemon's next word is the next revision.
    changed(pr({ revision: 9, state: "open" }));
    expect(dashboard()?.authored[0]?.state).toBe("open");
  });

  it("a pull request that changed is one new object: the dashboard is the same one until then", () => {
    const { result } = renderHook(() => useDashboard());
    expect(result.current).toBeNull();
    const rows = [pr({ revision: 1 }), pr({ number: 43, revision: 1 })];
    act(() => {
      dashboardResource.set(DASHBOARD_KEY, { data: dashboardView({ authored: rows }) });
    });
    const first = result.current;
    act(() => {
      branch(pr({ revision: 1 }), pr({ number: 44, revision: 5 }));
    });
    expect(result.current).toBe(first);
    act(() => {
      changed(pr({ number: 43, revision: 2, title: "New" }));
    });
    expect(result.current).not.toBe(first);
    expect(result.current?.authored[0]).toBe(first?.authored[0]);
    expect(result.current?.authored[1]?.title).toBe("New");
  });

  it("an event for a pull request that nothing here names keeps no copy of it", () => {
    branch(pr({ revision: 1 }));
    changed(pr({ number: 777, revision: 2 }));
    expect(held()).toEqual([KEY]);
    expect(toGhEventView(create(GhEventSchema, { event: { case: "pullRequestChanged", value: create(GhEvent_PullRequestChangedSchema, { repoSlug: "acme/app", number: 1 }) } }))).toBeNull();
  });

  describe("a push that the lists have before the detail", () => {
    const of = (passed: number) => ({ state: "pending" as const, total: 3, passed, failed: 0, pending: 3 - passed, skipped: 0 });
    const before = { headSha: "a", baseSha: "a0", checks: of(3), updatedAtMs: 1000, additions: 1, mergeState: "clean" as const };
    const after = { headSha: "b", baseSha: "b0", checks: of(0), updatedAtMs: 2000, additions: 9, mergeState: "blocked" as const };
    const listed = (p: PullRequestView) => {
      dashboardResource.set(DASHBOARD_KEY, { data: dashboardView({ authored: [p] }) });
    };

    it("leaves the detail the commit it is of, with what belongs to it, until it is read again", () => {
      const read = detailView(pr({ revision: 1, ...before }));
      pullRequestDetailResource.set(KEY, { data: read });
      expect(pullRequestDetail(KEY)?.refreshing).toBe(false);
      listed(pr({ revision: 2, ...after, title: "New", draft: true }));
      // What is not the commit's is the same everywhere.
      expect(pullRequestDetail(KEY)).toMatchObject({ refreshing: true, checksBehind: false, pullRequest: { ...before, title: "New", draft: true } });
      expect(dashboard()?.authored[0]).toMatchObject(after);
      pullRequestDetailResource.set(KEY, { data: detailView(pr({ revision: 3, ...after })) });
      expect(pullRequestDetail(KEY)).toMatchObject({ refreshing: false, pullRequest: after });
    });

    it("is not put back by a detail that is behind, whichever arrives first", () => {
      // As the daemon gives it: its own commit, and no revision.
      const behind = detailView(pr({ revision: 0, ...before, title: "New" }), { refreshing: true });
      listed(pr({ revision: 2, ...after, title: "New" }));
      pullRequestDetailResource.set(KEY, { data: behind });
      expect(dashboard()?.authored[0]).toMatchObject(after);
      expect(pullRequestDetail(KEY)).toMatchObject({ refreshing: true, pullRequest: before });

      dashboardResource.store.setState({ entries: {} });
      pullRequestDetailResource.store.setState({ entries: {} });
      pullRequestDetailResource.set(KEY, { data: behind });
      listed(pr({ revision: 2, ...after, title: "New" }));
      expect(dashboard()?.authored[0]).toMatchObject(after);
      expect(pullRequestDetail(KEY)).toMatchObject({ refreshing: true, pullRequest: before });
    });
  });

  it("the check list is behind once the rollup moved, until a copy that is current has been read", () => {
    const checks = (passed: number) => ({ state: "pending" as const, total: 3, passed, failed: 0, pending: 3 - passed, skipped: 0 });
    const read = (revision: number, passed: number, refreshing: boolean) => {
      pullRequestDetailResource.set(KEY, { data: detailView(pr({ revision, checks: checks(passed) }), { refreshing }) });
    };
    const behind = () => pullRequestDetail(KEY)?.checksBehind;
    read(1, 1, true); // not known to be current: nothing to compare with
    expect(behind()).toBe(false);
    read(1, 1, false);
    changed(pr({ revision: 2, checks: checks(2) }));
    expect(behind()).toBe(true);
    read(2, 2, true); // the daemon's copy, its list still the one from before
    expect(behind()).toBe(true);
    read(2, 2, false);
    expect(behind()).toBe(false);
  });

  it("copies go with the last list or detail that names them; a detail being read holds its row", () => {
    dashboardResource.set(DASHBOARD_KEY, { data: dashboardView({ authored: [pr(), pr({ number: 1 })], reviewed: [pr({ number: 2 })] }) });
    branch(pr({ number: 1 }));
    pullRequestDetailResource.store.setState({ entries: { [KEY]: { data: null, error: null, loading: true } } });
    expect(held()).toEqual(["acme/app#1", "acme/app#2", KEY]);
    dashboardResource.set(DASHBOARD_KEY, { data: dashboardView() });
    expect(held()).toEqual(["acme/app#1", KEY]);
    branch();
    expect(held()).toEqual([KEY]);
    pullRequestDetailResource.store.setState({ entries: {} });
    expect(usePullRequestsStore.getState()).toEqual({ byKey: {}, names: {}, projectOnly: {} });
  });

  it("what only the project-wide lists name is not known while nobody has them polled", () => {
    const project = { pullRequests: [pr(), pr({ number: 1 })], totalCount: 2, searchUrl: "" };
    dashboardResource.set(DASHBOARD_KEY, { data: dashboardView({ authored: [pr({ number: 1 })], projectOpen: project }) });
    const known = (key: string) => renderHook(() => useKnownPullRequest(key)).result.current;
    expect(known(KEY)).toBeNull();
    expect(known("acme/app#1")).not.toBeNull();
    const release = watchProjects();
    expect(known(KEY)).not.toBeNull();
    release();
    // Its own detail vouches for it.
    pullRequestDetailResource.set(KEY, { data: detailView(pr()) });
    expect(known(KEY)).not.toBeNull();
  });

  it("invalidateWatchedGhOnReconnect invalidates watched branch and detail resources", () => {
    const bInv = vi.spyOn(branchPullRequestsResource, "invalidate");
    const dInv = vi.spyOn(pullRequestDetailResource, "invalidate");
    invalidateWatchedGhOnReconnect();
    expect(bInv).toHaveBeenCalledTimes(1);
    expect(dInv).toHaveBeenCalledTimes(1);
    bInv.mockRestore();
    dInv.mockRestore();
  });
});
