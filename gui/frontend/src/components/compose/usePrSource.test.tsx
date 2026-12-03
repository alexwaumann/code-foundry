import { cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRequestView } from "@/api/gh";
import type { ThreadView } from "@/api/threads";

vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));

const { GP_SLUG, seedPrWorld, SLUG } = await import("@/test/prWorld");
const { branchKey, branchPullRequestsResource, DASHBOARD_KEY, dashboardResource, isProjectsWatched, pullRequestDetailResource, usePollStore } = await import("@/stores/gh");
const { resetPrefetch } = await import("@/stores/prPrefetch");
const { useThreadsStore } = await import("@/stores/threads");
const { useKnownPullRequests } = await import("@/stores/knownPrs");
const { usePrSource } = await import("./useRefSources");
const { CompletionCard } = await import("./CompletionCard");
type Completion = import("./useCompletion").Completion;

/**
 * The composer's `#` source over the mock's dashboards (src/test/prWorld.ts) and the shared
 * list of known pull requests (stores/knownPrs.ts): every repository, the draft's own
 * first; the project-wide lists under the lease; branch lists, details and the threads'
 * linked pull requests; a composer with no project. The card draws the hint. Picking one
 * into the real editor is e2e/composer-prs.spec.ts's.
 */

let world = seedPrWorld();

beforeEach(() => {
  world = seedPrWorld();
  resetPrefetch();
  usePollStore.setState({ lastError: "" });
  dashboardResource.store.setState({ entries: {} });
  branchPullRequestsResource.store.setState({ entries: {} });
  pullRequestDetailResource.store.setState({ entries: {} });
  useThreadsStore.setState({ byId: {}, order: [] });
});

afterEach(() => {
  cleanup();
});

const trigger = (query: string) => ({ char: "#" as const, query, from: 0, to: query.length + 1 });

/** The source's rows once listed: [label, hint, detail]. */
async function rowsFor(query: string, slugs: readonly string[]) {
  const { result } = renderHook(() => usePrSource(trigger(query), slugs));
  await waitFor(() => {
    expect(result.current.groups[0]?.items.length).toBeGreaterThan(0);
  });
  return { result, rows: () => (result.current.groups[0]?.items ?? []).map((i) => [i.label, i.hint, i.detail]) };
}

function linkThread(id: string, links: readonly [string, number][]): void {
  const linkedPullRequests = links.map(([slug, number]) => ({ slug, number, url: `https://github.com/${slug}/pull/${String(number)}`, linkedAt: null }));
  useThreadsStore.setState((s) => ({ byId: { ...s.byId, [id]: { id, linkedPullRequests } as unknown as ThreadView } }));
}

describe("usePrSource", () => {
  it("every repository, the draft's own first among equal matches; one repository listed: no hint", async () => {
    const own = await rowsFor("1", [SLUG]);
    expect(own.rows().every(([, hint]) => hint === undefined)).toBe(true);
    expect(own.rows().map(([label]) => label)).toEqual(["#142", "#148", "#139", "#149", "#145"]);
    cleanup();
    const gp = await rowsFor("1", [GP_SLUG]);
    expect(gp.rows().map(([label]) => label)).toEqual(["#14", "#16", "#15", "#12", "#11"]);
  });

  it("rows spanning repositories show each one's as the hint; a better match elsewhere still leads", async () => {
    const { result, rows } = await rowsFor("14", [SLUG]);
    expect(rows()[0]).toEqual(["#14", GP_SLUG, "renderer: subpixel glyph positioning"]);
    expect(rows().slice(1).map(([, hint]) => hint)).toEqual([SLUG, SLUG, SLUG, SLUG]);
    expect(result.current.groups[0]?.items[0]?.tag).toEqual({ tagKind: "pr", slug: GP_SLUG, number: 14 });
  });

  it("a composer with no project gets # too, over every repository", async () => {
    const { result, rows } = await rowsFor("139", []);
    expect(result.current.available).toBe(true);
    expect(rows()).toEqual([["#139", undefined, "feat(thread): JSONL transcript discovery"]]);
  });

  it("the project-wide lists are listed while # is live, which holds their lease; it ends with the card", async () => {
    const { rows, result } = await rowsFor("148", [SLUG]);
    expect(rows()).toEqual([["#148", undefined, "feat(prs): per-project open pull requests"]]);
    expect(isProjectsWatched()).toBe(true);
    expect(world.reads.dashboardWatch).toContain(true);
    expect(result.current.available).toBe(true);
    cleanup();
    expect(isProjectsWatched()).toBe(false);
  });

  it("a cached branch list's and a cached detail's pull requests count", async () => {
    const pr = (n: number, title: string) => ({ ...world.dashboard.authored[0], number: n, title, repoSlug: "elsewhere/repo", updatedAtMs: 1 }) as PullRequestView;
    branchPullRequestsResource.store.setState({ entries: { [branchKey("elsewhere/repo", "b")]: { data: { pullRequests: [pr(901, "from a branch")] } as never, error: null, loading: false } } });
    pullRequestDetailResource.store.setState({ entries: { "elsewhere/repo#902": { data: { pullRequest: pr(902, "from a detail") } as never, error: null, loading: false } } });
    const { rows } = await rowsFor("90", []);
    expect(rows()).toEqual([
      ["#902", undefined, "from a detail"],
      ["#901", undefined, "from a branch"],
    ]);
  });

  it("a linked pull request nothing has read is listed by number with its repository, then its detail is read once for a title", async () => {
    linkThread("s-1", [[SLUG, 131]]);
    linkThread("s-2", [[SLUG, 131]]);
    const { rows } = await rowsFor("131", []);
    await waitFor(() => {
      expect(rows()).toEqual([["#131", undefined, "feat(gui): tabbed terminals (superseded by split panes)"]]);
    });
    expect(world.reads.detail.get(`${SLUG}#131`)).toBe(1);
  });

  it("no card until the dashboard has loaded, even with linked pull requests; nothing while # is not live", async () => {
    linkThread("s-1", [[SLUG, 131]]);
    const { result, rerender } = renderHook(({ q }: { q: string | null }) => usePrSource(q === null ? null : trigger(q), []), { initialProps: { q: null as string | null } });
    expect(result.current.available).toBe(false);
    expect(dashboardResource.watched()).not.toContain(DASHBOARD_KEY);
    rerender({ q: "131" });
    expect(result.current.available).toBe(false);
    await waitFor(() => {
      expect(result.current.available).toBe(true);
    });
  });
});

describe("useKnownPullRequests", () => {
  it("not watching: an empty list, no watch, no lease", () => {
    linkThread("s-1", [[SLUG, 131]]);
    const { result } = renderHook(() => useKnownPullRequests(false));
    expect(result.current).toEqual({ list: [], loaded: false });
    expect(dashboardResource.watched()).toEqual([]);
    expect(isProjectsWatched()).toBe(false);
  });

  it("watching: each pull request once, linked ones marked", async () => {
    linkThread("s-1", [[SLUG, 139]]);
    const { result } = renderHook(() => useKnownPullRequests(true));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });
    const keys = result.current.list.map((k) => k.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(result.current.list.find((k) => k.key === `${SLUG}#139`)?.linked).toBe(true);
    // #138 is in recentlyMerged and projectMerged: once.
    expect(keys.filter((k) => k === `${SLUG}#138`)).toHaveLength(1);
  });
});

describe("CompletionCard", () => {
  it("draws a row's hint beside its label", () => {
    const completion = {
      show: "list",
      label: "Pull requests",
      groups: [{ key: "prs", heading: null, items: [{ key: `${GP_SLUG}#12`, label: "#12", hint: GP_SLUG, detail: "renderer: port glyph cache to the new atlas", tag: { tagKind: "pr", slug: GP_SLUG, number: 12 } }] }],
      emptyText: "",
      selected: 0,
      listId: "l",
      optionId: (i: number) => `l-${String(i)}`,
      aria: null,
      onTrigger: () => undefined,
      onKey: () => false,
      select: () => undefined,
      insert: () => undefined,
    } as unknown as Completion;
    render(<CompletionCard completion={completion} />);
    const row = screen.getAllByTestId("completion-item")[0] as HTMLElement;
    expect(within(row).getByTestId("completion-label").textContent).toBe("#12");
    expect(within(row).getByTestId("completion-hint").textContent).toBe(GP_SLUG);
  });
});
