import { expect, test, type Page } from "@playwright/test";
import { appPath, CF, mockUrl, resetMock, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * The owner's test feedback on the shell, what only a browser shows: at the window's minimum
 * width the panes of a column fold together rather than being drawn at half their minimum; a
 * short row folds to horizontal strips. Which panes fold is vitest's
 * (shell/geometry/rails.test.ts).
 */

type Tab = Record<string, unknown> & { id: string };
type Node = { t: "pane"; id: string; tabs: Tab[]; active: string } | { t: "split"; id: string; dir: "row" | "col"; kids: Node[]; sizes: number[] };
type Draft = { id: string; label: string; params: Record<string, string> };

const thread = (id: string): Tab => ({ id: `t-${id}`, kind: "thread", thread: id });
const diff = (thread: string): Tab => ({ id: `t-diff-${thread}`, kind: "diff", thread, params: { project: "repo-cf", worktree: CF }, title: "Diff" });
const composer: Tab = { id: "t-composer", kind: "compose", params: {} };
const projects: Tab = { id: "t-projects", kind: "projects", title: "Projects" };
const compose = (draft: string): Tab => ({ id: `t-c-${draft}`, kind: "compose", params: { draft } });
const pane = (id: string, tabs: Tab[], active = tabs[0]?.id ?? ""): Node => ({ t: "pane", id, tabs, active });
const split = (id: string, dir: "row" | "col", sizes: number[], ...kids: Node[]): Node => ({ t: "split", id, dir, sizes, kids });

async function seed(root: Node, focus: string, mru: string[] = [], drafts: Draft[] = []): Promise<void> {
  const state = { v: 1, spaces: [{ id: "sp-main", name: "Main", root, focus, mru, drafts }], current_space: "sp-main", default_space: "sp-main" };
  const res = await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) });
  expect(res.ok).toBe(true);
}

async function openShell(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(`${appPath}&shell=1`);
  await expect(page.getByTestId("shell-grid")).toBeVisible();
}

/** Sizes the window so the grid is `w` px wide (the sidebar keeps its own width). */
async function gridWidth(page: Page, w: number): Promise<void> {
  const vp = page.viewportSize() ?? { width: 1400, height: 900 };
  const grid = await page.getByTestId("shell-grid").boundingBox();
  if (!grid) throw new Error("no grid");
  await page.setViewportSize({ width: Math.round(vp.width - grid.width + w), height: vp.height });
  await expect.poll(async () => Math.round((await page.getByTestId("shell-grid").boundingBox())?.width ?? 0)).toBe(w);
}

const rails = (page: Page) => page.getByTestId("shell-rail").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-pane-id") ?? ""}:${e.getAttribute("data-orientation") ?? ""}`).sort());
const paneBox = async (page: Page, id: string) => page.locator(`[data-testid="shell-pane"][data-pane-id="${id}"]`).boundingBox();

/**
 * The owner's layout: a thread (s-1), a column of a draft over a thread (s-3), a pane with a
 * thread (s-4), s-1's diff, an empty composer and Projects; one thread (s-5) under the row.
 */
function ownerLayout(active: string): Node {
  return split(
    "s-root",
    "col",
    [0.6, 0.4],
    split(
      "s-row",
      "row",
      [0.33, 0.33, 0.34],
      pane("p-a", [thread("s-1")]),
      split("s-mid", "col", [0.5, 0.5], pane("p-cmp", [compose("d-1")]), pane("p-b", [thread("s-3")])),
      pane("p-c", [thread("s-4"), diff("s-1"), composer, projects], active),
    ),
    pane("p-d", [thread("s-5")]),
  );
}
const OWNER_DRAFTS: Draft[] = [{ id: "d-1", label: "this is pretty cool", params: {} }];
/** The window's minimum width (940) less the default sidebar (240) and its gaps. */
const MIN_GRID = 940 - 240 - 24;

test.beforeEach(async () => {
  await resetMock();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

// Its Projects tab draws as the app draws it: the package, in its page view.
test.beforeEach(async ({ page }) => {
  await nativePages(page);
});

test("at the minimum width, the middle column folds whole instead of being drawn at half its minimum", async ({ page }) => {
  await seed(ownerLayout("t-diff-s-1"), "p-c", ["t-diff-s-1", "t-s-1"], OWNER_DRAFTS);
  await openShell(page, 1400, 900);
  await gridWidth(page, MIN_GRID);
  await expect.poll(() => rails(page)).toEqual(["p-b:vertical", "p-cmp:vertical"]);
  // The diff's thread and the diff share what is left; nothing else is open in the row.
  const a = await paneBox(page, "p-a");
  const c = await paneBox(page, "p-c");
  // In proportion to their minimums, both 480 now: half each.
  expect(Math.round((a?.width ?? 0) / (c?.width ?? 1) * 100) / 100).toBeCloseTo(1, 1);
});

test("a row too short for its panes folds them to horizontal strips", async ({ page }) => {
  await seed(split("s-root", "col", [0.5, 0.5], split("s-row", "row", [0.5, 0.5], pane("p-a", [diff("s-1"), thread("s-3")]), pane("p-b", [composer, projects])), pane("p-c", [thread("s-1")])), "p-c", ["t-s-1"]);
  await openShell(page, 1400, 420);
  await expect.poll(() => rails(page)).toEqual(["p-a:horizontal", "p-b:horizontal"]);
  const strip = await page.locator('[data-testid="shell-rail"][data-pane-id="p-a"]').boundingBox();
  expect(Math.round(strip?.height ?? 0)).toBe(36);
  // Its tabs' icons, the selected one marked, a click unfolds it on that tab.
  await expect(page.locator('[data-testid="shell-rail"][data-pane-id="p-a"] [data-testid="shell-rail-tab"]')).toHaveCount(2);
  await expect(page.locator('[data-testid="shell-rail"][data-pane-id="p-a"] [data-testid="shell-rail-tab"][data-active]')).toHaveAttribute("data-tab-id", "t-diff-s-1");
});
