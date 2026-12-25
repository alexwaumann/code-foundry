import { act, cleanup, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckRollupView, PullRequestDetailView, PullRequestView } from "@/api/gh";

/**
 * One pull request in several views at once (stores/pullRequests.ts): the Pull Requests page,
 * its tab, a thread's tag in the sidebar. What changes about it changes in all of them in one
 * commit, and the page renders the one row.
 */

const drawn = vi.hoisted(() => vi.fn());
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));
vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));
vi.mock("@/lib/pr/PrBits", async (orig) => {
  const real = await orig<typeof import("@/lib/pr/PrBits")>();
  return {
    ...real,
    Diff: (props: { pr: PullRequestView }) => {
      drawn(props.pr.number);
      return <real.Diff {...props} />;
    },
  };
});

const { resetDaemon } = await import("@/test/daemonFakes");
const { prSummary, seedPrWorld, SLUG } = await import("@/test/prWorld");
const { resetPrStores, settle } = await import("@/test/prPanelHarness");
const { dashboardView } = await import("@/test/pullRequests");
const { applyGhEvent, DASHBOARD_KEY, dashboardResource, pullRequestDetailResource, pullRequestKey } = await import("@/stores/gh");
const { useThreadsStore } = await import("@/stores/threads");
const { LinkedPrsBadge } = await import("@/components/sidebar/LinkedPrsBadge");
const { PullRequestSurface } = await import("@/components/pr/PullRequestSurface");
const { PullRequestsPage } = await import("./PullRequestsPage");

/** Above what the world's own answers have (prWorld told). */
const R = 1_000_000;
const checks = (passed: number): CheckRollupView => ({ state: "pending", total: 9, passed, failed: 0, pending: 9 - passed, skipped: 0 });
const row = (number: number, o: Partial<PullRequestView> = {}) => prSummary(Date.now(), SLUG, number, `Change ${String(number)}`, { checks: checks(1), revision: R, ...o });
// Few enough that the page does not virtualize them: every row is there.
const NUMBERS = Array.from({ length: 12 }, (_, i) => i + 1);
const list = (seven: Partial<PullRequestView> = {}) => dashboardView({ authored: NUMBERS.map((n) => row(n, n === 7 ? seven : {})), viewer: { login: "alexwaumann", name: "", url: "" } });

let detail: PullRequestDetailView;

beforeEach(async () => {
  resetDaemon();
  const world = seedPrWorld();
  // Any whole one: with a check list, which the tab counts from.
  detail = { ...(world.detail(145) as PullRequestDetailView), pullRequest: row(7) };
  world.dashboard = list();
  world.details.clear();
  await resetPrStores({ kind: "none" });
  useThreadsStore.setState({ byId: { t: { id: "t", linkedPullRequests: [{ slug: SLUG, number: 7, url: "" }] } as never }, order: ["t"] });
});

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {}, order: [] });
});

describe("one copy of a pull request", () => {
  async function open() {
    // What the views say at each commit: the DOM is already the commit's when React calls onRender.
    const seen: ReturnType<typeof said>[] = [];
    /** What each view says of #7. */
    const said = () => ({
      page: document.querySelector('[data-nav-key$="#7"]')?.textContent,
      tab: [screen.getByTestId("pr-header").dataset.state, screen.queryAllByTestId("pr-ready-title").map((e) => e.textContent).find((s) => s.includes("check"))],
      sidebar: screen.getByTestId("row-linked-prs").dataset.state,
    });
    let watching = false;
    const onRender = () => {
      if (watching) seen.push(said());
    };
    const key = pullRequestKey(SLUG, 7);
    render(
      <Profiler id="views" onRender={onRender}>
        <PullRequestsPage />
        <PullRequestSurface tabId="tab" slug={SLUG} number={7} />
        <LinkedPrsBadge id="t" />
      </Profiler>,
    );
    await settle();
    act(() => {
      dashboardResource.set(DASHBOARD_KEY, { data: list() });
      pullRequestDetailResource.set(key, { data: detail });
    });
    watching = true;
    drawn.mockClear();
    return { seen, said };
  }

  it("a check count, then a merge: no commit has one view ahead of another", async () => {
    const { seen, said } = await open();
    const before = said();
    expect(before.tab[1]).toContain("2 checks failing"); // its own list's count
    act(() => {
      applyGhEvent({ kind: "pullRequestChanged", repoSlug: SLUG, number: 7, headRef: "", pullRequest: row(7, { checks: checks(5), revision: R + 1 }) });
    });
    const moved = said();
    expect(moved.page).not.toBe(before.page);
    expect(moved.tab[1]).toContain("4 checks running");
    // React may commit again after (an effect): never with an old value in one of them.
    expect(new Set(seen.map((s) => JSON.stringify(s)))).toEqual(new Set([JSON.stringify(moved)]));
    seen.length = 0;
    act(() => {
      applyGhEvent({ kind: "pullRequestChanged", repoSlug: SLUG, number: 7, headRef: "", pullRequest: row(7, { state: "merged", mergedAtMs: Date.now(), revision: R + 2 }) });
    });
    const merged = said();
    expect([merged.tab[0], merged.sidebar]).toEqual(["merged", "merged"]);
    expect(merged.page).toBeUndefined(); // out of the open ones, before the lists are read again
    expect(new Set(seen.map((s) => JSON.stringify(s)))).toEqual(new Set([JSON.stringify(merged)]));
  });

  it("a poll that brings the whole list again with one change renders that row only; one with none renders nothing", async () => {
    await open();
    act(() => {
      dashboardResource.set(DASHBOARD_KEY, { data: list({ checks: checks(5), revision: R + 1 }) });
    });
    expect(drawn.mock.calls).toEqual([[7]]);
    drawn.mockClear();
    act(() => {
      dashboardResource.set(DASHBOARD_KEY, { data: list({ checks: checks(5), revision: R + 1 }) });
    });
    expect(drawn).not.toHaveBeenCalled();
  });
});
