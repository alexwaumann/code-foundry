import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pagePreferences, reportPageErrors, type PluginView, type SurfaceUpdateView } from "@/api/plugin";
import type { ProjectView } from "@/api/project";
import { useMenus } from "@/components/plugin/tabMenu";
import { useBackgroundPanes } from "@/shell/pageCache";
import { PanelKeyContext } from "@/shell/panelKeyContext";
import { ShellPaneContext } from "@/shell/paneContext";
import { applyPluginEvent, usePluginsStore } from "@/stores/plugins";
import { useProjectsStore } from "@/stores/projects";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";
import { DEFAULT_BASE, DEFAULT_HEAD, diffTab, type DiffTarget } from "@/surfaces/diffTarget";
import { diffSurface } from "@/surfaces/diff";
import { prDiffSurface } from "@/surfaces/prdiff";
import { prDiffTab } from "@/surfaces/prDiffTarget";
import type { Tab } from "@/shell/host";
import { push, resetSurfaces, surfaces } from "@/test/pluginSurfaceFakes";

vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));
vi.mock("@/api/plugin", async (orig) => ({ ...(await orig<typeof import("@/api/plugin")>()), ...(await import("@/test/pluginSurfaceFakes")).surfaceFakes, pagePreferences: vi.fn(), reportPageErrors: vi.fn() }));
vi.mock("@/api/compare", async (orig) => ({ ...(await orig<typeof import("@/api/compare")>()), compareWorktree: () => new Promise(() => {}), listCompareCommits: () => new Promise(() => {}) }));
vi.mock("./PrDiffView", () => ({ PrDiffView: () => <div data-testid="pr-diff" /> }));

const { layoutSettled, resetFakeLayout, threadSeed } = await import("@/test/fakeLayout");
const { tabPlace, useTabPlace } = await import("@/shell/host");

/** The Diff tab and a pull request's drawn by a plugin: what its page is told, and what it may set (DiffView, PrDiffTab). */

const W = "/src/web.wt/feat";
const KEY = "thread:s-1";
const target = (o: Partial<DiffTarget> = {}): DiffTarget => ({ project: "web", worktree: W, base: DEFAULT_BASE, head: DEFAULT_HEAD, file: "", oldPath: "", own: true, ...o });
const surface = (id: string, provides: string, scope: string) => ({ id, title: "Changes", kind: `plugin.reader.${id}`, provides, scope, when: "", icon: "", showCommand: "" });
const reader = { name: "reader", displayName: "Reader", enabled: true, state: "running", needsConsent: false, surfaces: [surface("diff", "diff", "worktree"), surface("pr-diff", "pull-request-diff", "pr")] } as unknown as PluginView;

const messages: Record<string, unknown>[] = [];
const mounts = () => messages.filter((m) => m.type === "mount").map((m) => m.id as string);
const locations = () => messages.filter((m) => m.type === "post").map((m) => m.data as Record<string, unknown>).filter((m) => m.type === "cf:view:snapshot").map((m) => m.location);
function say(instance: string, data: object) {
  act(() => {
    window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: mounts().at(-1), packet: { type: "message", origin: "null", json: JSON.stringify({ instance, ...data }) }, present: true } }));
  });
}
const setLocation = (instance: string, change: unknown) => { say(instance, { type: "cf:view:location", change }); };
const settle = () => act(async () => { await layoutSettled(); });
const state = (instance: string, phase: "live" | "failed"): SurfaceUpdateView => ({ kind: "state", instance, phase, message: "", pluginState: "running" });
const page = (instance: string, backgroundOwner = ""): SurfaceUpdateView => ({
  kind: "view", instance, version: 1,
  page: { details: { labels: {} }, key: "ui/index.html", title: "Changes", html: "<p>diff</p>", preferencesId: "b " + instance, model: { projectId: "web", worktreePath: W }, bundle: { entry: "ui/index.html", packageSession: "s", backgroundOwner, assets: {}, reads: [], commands: [] } },
});

function choose(values: Record<string, string>) {
  act(() => { useSettingsStore.setState({ snapshot: { values, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } }); });
}

function Live({ id, background }: { id: string; background?: boolean }) {
  const tab = useTabPlace(KEY, (p) => p.tabs.find((t) => t.id === id));
  const spec = tab?.kind === "diff" ? diffSurface : prDiffSurface;
  return (
    <PanelKeyContext value={KEY}>
      <ShellPaneContext value={{ paneId: "p", tabId: id, focused: true, ...(background && { background }) }}>{tab && spec.render(tab)}</ShellPaneContext>
    </PanelKeyContext>
  );
}
/** The layout with thread s-1's tab and these, and the first of them on screen. */
async function show(...tabs: Tab[]) {
  const seed = threadSeed("s-1");
  const pane = seed.spaces[0]?.root;
  tabs.forEach((tab, i) => pane?.tabs?.push({ id: `t-${String(i)}`, kind: tab.kind, thread: "s-1", title: tab.title, params: { ...tab.params } }));
  if (pane) pane.active = "t-0";
  await resetFakeLayout(seed);
  const shown = render(<Live key="t-0" id="t-0" />);
  await settle();
  return shown;
}
const tabNow = (i = 0) => tabPlace(KEY).tabs.find((t) => t.id === `t-${String(i)}`);
/** The surface answers with its page, and the page is up. */
async function live(instance: string, backgroundOwner?: string) {
  act(() => { push([state(instance, "live"), page(instance, backgroundOwner)]); });
  await settle();
  say(instance, { type: "cf:view:ready" });
  await settle();
}

beforeEach(() => {
  resetSurfaces();
  messages.length = 0;
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
  vi.mocked(pagePreferences).mockReset().mockResolvedValue({ state: "", shared: "" });
  vi.mocked(reportPageErrors).mockReset().mockResolvedValue();
  usePluginsStore.setState(applyPluginEvent({ byName: {}, order: [], loaded: false, epoch: 0, dirs: null }, { kind: "snapshot", plugins: [reader] }));
  const status = { upstream: "", ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, dirty: false, refreshedAtMs: 1, baseRef: "origin/main" };
  const project: ProjectView = { id: "web", path: "/src/web", name: "web", defaultBranch: "main", githubSlug: "o/web", remotes: ["origin"], git: true, worktrees: [{ projectId: "web", path: W, branch: "feat/sidebar", head: "abc", detached: false, isMain: false, status }] };
  useProjectsStore.setState({ byId: { web: project }, order: ["web"] });
  useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
  choose({ "plugins.diff_view": "plugin.reader.diff", "plugins.pull_request_diff_view": "plugin.reader.pr-diff" });
});
afterEach(async () => {
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  vi.unstubAllGlobals();
  await layoutSettled();
});

const I = `reader/diff/worktree:1:${W}`;

describe("a Diff tab", () => {
  it("is the app's own, with nothing asked of a plugin, until one is chosen", async () => {
    choose({});
    await show(diffTab(target()));
    expect(screen.getByTestId("diff-surface")).toBeTruthy();
    expect(surfaces.streams).toHaveLength(0);
  });

  it("is the app's own for what no page could compare", async () => {
    useProjectsStore.setState((s) => ({ byId: { web: { ...(s.byId.web as ProjectView), worktrees: [] } } }));
    await show(diffTab(target()));
    expect(screen.getByTestId("diff-missing")).toBeTruthy();
    expect(surfaces.streams).toHaveLength(0);
  });

  it("is one page for the checkout, whatever is compared: sides and file come as its location", async () => {
    await show(diffTab(target({ file: "a.ts", seq: 5 })));
    expect(surfaces.streams.map((s) => s.ref)).toMatchObject([{ plugin: "reader", surface: "diff", target: `worktree:${W}`, context: { activeThreadId: "s-1", activeProjectId: "" } }]);
    await live(I);
    expect(screen.queryByTestId("diff-surface")).toBeNull();
    expect(locations()).toEqual([{ base: { kind: "merge-base" }, head: { kind: "working-tree" }, path: "a.ts", seq: 5 }]);
    // Another call of a thread, as the daemon puts it in the tab.
    const { setTabParams } = await import("@/shell/host");
    act(() => { setTabParams("current", "t-0", (now) => ({ ...now, head: "staged", path: "b.ts", seq: "6" })); });
    await settle();
    expect(locations().at(-1)).toEqual({ base: { kind: "merge-base" }, head: { kind: "index" }, path: "b.ts", seq: 6 });
    // What only the app's own view reads is no news to the page.
    const sent = locations().length;
    act(() => { setTabParams("current", "t-0", (now) => ({ ...now, filter: "x", fold: "1" })); });
    await settle();
    expect(locations()).toHaveLength(sent);
    expect(mounts()).toHaveLength(1);
    expect(surfaces.streams).toHaveLength(1);
  });

  it("keeps the sides and the file that the page sets, and tells it of them", async () => {
    await show(diffTab(target({ file: "b.ts", oldPath: "a.ts", seq: 5, filter: "x" })));
    await live(I);
    setLocation(I, { head: { kind: "ref", ref: "HEAD" } });
    setLocation(I, { path: "c.ts" });
    await settle();
    expect(tabNow()?.params).toEqual({ project: "web", worktree: W, own: "1", filter: "x", head: "ref:HEAD", path: "c.ts", seq: "5" });
    expect(locations().at(-1)).toEqual({ base: { kind: "merge-base" }, head: { kind: "ref", ref: "HEAD" }, path: "c.ts", seq: 5 });
    expect(reportPageErrors).not.toHaveBeenCalled();
  });

  it("hands the commit that it is at to the app's own view with the way back, and takes it from there", async () => {
    const sha = "c".repeat(40), parent = "b".repeat(40);
    const commit = { sha, back: { base: { kind: "merge-base" }, head: { kind: "working-tree" }, path: "b.ts", oldPath: "a.ts" } };
    const own = { project: "web", worktree: W, own: "1" };
    const there = { ...own, base: `ref:${parent}`, head: `ref:${sha}`, commit: sha, backBase: "merge-base", backHead: "working", backPath: "b.ts", backOldPath: "a.ts" };
    await show(diffTab(target({ file: "b.ts", oldPath: "a.ts" })));
    await live(I);
    setLocation(I, { base: { kind: "ref", ref: parent }, head: { kind: "ref", ref: sha }, path: null, commit });
    await settle();
    expect(tabNow()?.params).toEqual(there);
    expect(locations().at(-1)).toEqual({ base: { kind: "ref", ref: parent }, head: { kind: "ref", ref: sha }, commit, seq: 0 });
    act(() => { useMenus.getState().get("t-0")?.fallback?.run(); });
    fireEvent.click(screen.getByRole("button", { name: "All changes" }));
    await settle();
    expect(tabNow()?.params).toEqual({ ...own, path: "b.ts", oldPath: "a.ts" });
    // The other way: the app's view went to a commit, and the page knows the way back.
    const { setTabParams } = await import("@/shell/host");
    act(() => { setTabParams("current", "t-0", () => there); });
    act(() => { useMenus.getState().get("t-0")?.fallback?.run(); });
    await settle();
    await live(I);
    expect(locations().at(-1)).toMatchObject({ commit });
    setLocation(I, { ...commit.back, commit: null });
    await settle();
    expect(tabNow()?.params).toEqual({ ...own, path: "b.ts", oldPath: "a.ts" });
    expect(reportPageErrors).not.toHaveBeenCalled();
  });

  it("changes nothing for what the page may not set, and says so in the plugin's log", async () => {
    await show(diffTab(target({ thread: "s-1", paths: ["a.ts"] })));
    await live(I);
    const before = { ...tabNow()?.params };
    setLocation(I, { path: "b.ts", paths: [] });
    setLocation(I, { path: "../b.ts" });
    await settle();
    expect(tabNow()?.params).toEqual(before);
    expect(vi.mocked(reportPageErrors).mock.calls.at(-1)?.[1].map((e) => e.message)).toEqual(["setLocation: paths is not for the page to set", "setLocation: path: file \"../b.ts\" must be a path inside the worktree"]);
  });

  it("takes nothing from a page behind another tab, and a late word for the tab it is of", async () => {
    const B = "reader/diff/worktree:2:/src/web";
    const other = diffTab(target({ thread: "s-2", heading: "Other" }));
    const shown = await show(diffTab(target({ file: "a.ts" })), other);
    await live(I);
    shown.rerender(<Live key="t-0" id="t-0" background />);
    setLocation(I, { path: "hidden.ts" });
    await settle();
    expect(tabNow()?.params.path).toBe("a.ts");
    // The same document goes on with the other tab.
    shown.rerender(<Live key="t-1" id="t-1" />);
    await settle();
    await live(B);
    expect(mounts()).toHaveLength(1);
    setLocation(I, { path: "late.ts" });
    setLocation(B, { path: "its.ts" });
    await settle();
    expect(tabNow()?.params.path).toBe("late.ts");
    expect(tabNow(1)?.params.path).toBe("its.ts");
  });

  it.each([false, true])("hears of another file when it is in view again, where it can read it (works in background tabs: %s)", async (backgroundTabs) => {
    const { setTabParams } = await import("@/shell/host");
    renderHook(() => { useBackgroundPanes("1", ""); });
    const shown = await show(diffTab(target({ file: "a.ts", seq: 5 })));
    await live(I, backgroundTabs ? "reader" : undefined);
    shown.rerender(<Live key="t-0" id="t-0" background />);
    const sent = locations().length;
    for (const [path, seq] of [["b.ts", "6"], ["c.ts", "7"]] as const) act(() => { setTabParams("current", "t-0", (now) => ({ ...now, path, seq })); });
    await settle();
    expect(locations().slice(sent).map((l) => (l as { path: string }).path)).toEqual(backgroundTabs ? ["b.ts", "c.ts"] : []);
    shown.rerender(<Live key="t-0" id="t-0" />);
    await settle();
    expect(locations().at(-1)).toMatchObject({ path: "c.ts", seq: 7 });
    expect(locations().map((l) => (l as { path: string }).path).filter((p) => p === "b.ts")).toHaveLength(backgroundTabs ? 1 : 0);
  });

  it("is named by the app after what it compares, and its thread is named above the page", async () => {
    await show(diffTab(target()));
    await live(I);
    expect(tabNow()?.title).toBe("feat/sidebar vs main");
    expect(screen.queryByTestId("diff-model-band")).toBeNull();
    setLocation(I, { base: { kind: "ref", ref: "0".repeat(40) }, head: { kind: "index" } });
    await settle();
    expect(tabNow()?.title).toBe("Staged vs 0000000");
  });

  it("is named after the project's own default branch without a remote, unless that is checked out", async () => {
    const local = (branch: string, head = "abc") => {
      act(() => {
        useProjectsStore.setState((s) => {
          const web = s.byId.web as ProjectView;
          return { byId: { web: { ...web, remotes: [], worktrees: web.worktrees.map((w) => ({ ...w, branch, head, status: { ...w.status, baseRef: "" } })) } } };
        });
      });
    };
    local("feat/demo");
    await show(diffTab(target()));
    await live(I);
    expect(tabNow()?.title).toBe("feat/demo vs main");
    local("main");
    await settle();
    expect(tabNow()?.title).toBe("main vs HEAD");
    // No commit yet.
    local("feat/new", "");
    await settle();
    expect(tabNow()?.title).toBe("feat/new vs HEAD");
  });

  it("has a thread's words in the app's band, and the way back from what it left out", async () => {
    const framed = target({ thread: "s-2", heading: "Review", note: "Look here", paths: ["src"], hide: ["compare", "files"] });
    await show(diffTab(framed));
    // Another instance than the checkout's own tab.
    expect(surfaces.streams[0]?.ref.target).toBe(`worktree:s-2%3AReview:${W}`);
    await live(I);
    expect(screen.getByTestId("diff-model-title").textContent).toContain("Review");
    expect(screen.getByTestId("diff-model-note").textContent).toBe("Look here");
    expect(tabNow()?.title).toBe("Review");
    expect(locations().at(-1)).toEqual({ base: { kind: "merge-base" }, head: { kind: "working-tree" }, paths: ["src"], hide: ["compare", "files"], seq: 0 });
    fireEvent.click(screen.getByTestId("diff-note-dismiss"));
    fireEvent.click(screen.getByTestId("diff-reveal"));
    await settle();
    expect(locations().at(-1)).toEqual({ base: { kind: "merge-base" }, head: { kind: "working-tree" }, seq: 0 });
    expect(screen.getByTestId("diff-model-title")).toBeTruthy();
    expect(mounts()).toHaveLength(1);
    // The app's own view has the band itself.
    act(() => { useMenus.getState().get("t-0")?.fallback?.run(); });
    expect(screen.getAllByTestId("diff-model-band")).toHaveLength(1);
    expect(screen.getByTestId("diff-surface").contains(screen.getByTestId("diff-model-band"))).toBe(true);
  });

  it("is the app's own when the plugin or its page fails", async () => {
    await show(diffTab(target({ thread: "s-1", note: "Why" })));
    expect(screen.getAllByTestId("diff-model-band")).toHaveLength(1);
    act(() => { push([state(I, "failed")]); });
    await settle();
    expect(screen.getByTestId("diff-surface")).toBeTruthy();
    expect(screen.getAllByTestId("diff-model-band")).toHaveLength(1);
    await live(I);
    expect(screen.queryByTestId("diff-surface")).toBeNull();
    say(I, { type: "cf:view:failed", kind: "error", message: "Error: no", where: "" });
    expect(screen.getByTestId("diff-surface")).toBeTruthy();
    expect(screen.getAllByTestId("diff-model-band")).toHaveLength(1);
  });
});

describe("a pull request's diff tab", () => {
  const P = "reader/pr-diff/pr:o/web#7";

  it("has one page for the pull request, and the file as its location", async () => {
    const tab = prDiffTab({ slug: "O/web", number: 7, file: "a.ts", seq: 3 });
    await show(tab);
    expect(surfaces.streams.map((s) => s.ref)).toMatchObject([{ surface: "pr-diff", target: "pr:o/web#7", context: { activeThreadId: "s-1" } }]);
    await live(P);
    expect(screen.queryByTestId("pr-diff")).toBeNull();
    expect(locations()).toEqual([{ path: "a.ts", seq: 3 }]);
    setLocation(P, { path: "b.ts" });
    setLocation(P, { base: { kind: "index" } });
    await settle();
    expect(tabNow()?.params).toEqual({ slug: "O/web", number: "7", path: "b.ts", seq: "3" });
    expect(locations().at(-1)).toEqual({ path: "b.ts", seq: 3 });
    expect(tabNow()?.title).toBe("Diff #7");
    expect(vi.mocked(reportPageErrors).mock.calls.at(-1)?.[1]).toMatchObject([{ message: "setLocation: base is not for the page to set" }]);
  });

  it("is the app's own without a plugin", async () => {
    choose({ "plugins.diff_view": "plugin.reader.diff" });
    await show(prDiffTab({ slug: "o/web", number: 7 }));
    expect(screen.getByTestId("pr-diff")).toBeTruthy();
    expect(surfaces.streams).toHaveLength(0);
  });
});
