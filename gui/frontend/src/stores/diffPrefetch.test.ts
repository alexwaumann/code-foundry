import { beforeEach, expect, it, vi } from "vitest";

/** The daemon's reads ahead for a plugin's page (prefetchResource), and the documents loaded with them. */
const ahead = vi.hoisted(() => ({ list: [] as { resource: string; argsJson: string; thread: string }[], fail: "", preloads: [] as [string, string | undefined][], drawn: false }));
vi.mock("@/api/plugin", async (orig) => ({
  ...(await orig<typeof import("@/api/plugin")>()),
  prefetchResource: (resource: string, argsJson: string, thread: string) => {
    ahead.list.push({ resource, argsJson, thread });
    return ahead.fail ? Promise.reject(Object.assign(new Error(ahead.fail), { code: 5 })) : Promise.resolve();
  },
}));
vi.mock("@/components/page/pagePreload", () => ({ preloadFor: (command: string, argsJson?: string) => { ahead.preloads.push([command, argsJson]); } }));
vi.mock("./pluginViews", async (orig) => ({
  ...(await orig<typeof import("./pluginViews")>()),
  // A plugin's page draws the diff view, or the app's own view does.
  getViewChoice: () => ({ chosen: ahead.drawn ? { id: "diff" } : null, builtIn: null }),
}));

const { pressComparison } = await import("./diffPrefetch");
const { resetPrefetch } = await import("./prefetch");

beforeEach(() => {
  Object.assign(ahead, { list: [], fail: "", preloads: [], drawn: true });
  resetPrefetch();
});

const tab = "thread:s-1";

it("reads the comparison that a new tab of the Diff Viewer starts with, for the tab's thread, beside its document", () => {
  pressComparison({ project: "p1", worktree: "/w/app" }, tab);
  // As useComparison asks for it: the sides of a new tab, by the names that diff.get has for them.
  const argsJson = '{"project":"p1","worktree":"/w/app","base":"merge-base","head":"working"}';
  expect(ahead.list).toEqual([{ resource: "diff.get", argsJson, thread: "s-1" }]);
  expect(ahead.preloads).toEqual([["diff.get", argsJson]]);
});

it("names the sides and paths it was given", () => {
  pressComparison({ project: "p1", worktree: "/w/app", base: { kind: "ref", ref: "main" }, head: { kind: "index" }, paths: ["src"] }, tab);
  expect(ahead.list.map((r) => JSON.parse(r.argsJson) as unknown)).toEqual([{ project: "p1", worktree: "/w/app", base: "main", head: "staged", paths: ["src"] }]);
});

it("reads nothing when the app's own view draws the diff", () => {
  ahead.drawn = false;
  pressComparison({ project: "p1", worktree: "/w/app" }, tab);
  expect(ahead.list).toEqual([]);
  expect(ahead.preloads).toEqual([]);
});

it("reads one checkout once while it is kept, however often it is pressed", () => {
  for (let i = 0; i < 3; i++) pressComparison({ project: "p1", worktree: "/w/app" }, tab);
  expect(ahead.list).toHaveLength(1);
});
