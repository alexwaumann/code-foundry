import { expect, test, type Page } from "@playwright/test";
import { appPath, mockUrl, resetMock, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * Plugin surfaces in a pane's "+" menu, against the mock's layout: a pick runs the surface's
 * show command with --pane and the mock daemon's layout opens its tab in that pane, which the
 * window then shows. Which surfaces are listed, where, and which verb each pick runs are
 * vitest's (components/shell/plusPlugins.test.tsx).
 */

type Node = { t: "pane"; id: string; tabs: Record<string, unknown>[]; active: string } | { t: "split"; id: string; dir: "row" | "col"; kids: Node[]; sizes: number[] };

const thread = (id: string) => ({ id: `t-${id}`, kind: "thread", thread: id });
const projects = { id: "t-proj", kind: "projects", title: "Projects" };
const pane = (id: string, tabs: Record<string, unknown>[], active = String(tabs[0]?.id)): Node => ({ t: "pane", id, tabs, active });
const LAYOUT: Node = { t: "split", id: "s-r", dir: "row", kids: [pane("p-1", [thread("s-1")]), pane("p-2", [projects])], sizes: [0.55, 0.45] };

async function seed(root: Node, focus: string): Promise<void> {
  const state = { v: 1, spaces: [{ id: "sp-main", name: "Main", root, focus, mru: [] }], current_space: "sp-main", default_space: "sp-main" };
  const res = await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) });
  expect(res.ok).toBe(true);
}

async function openShell(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await seed(LAYOUT, "p-1");
  await page.goto(`${appPath}&shell=1`);
  await expect(page.getByTestId("shell-grid")).toBeVisible();
}

const paneEl = (page: Page, id: string) => page.locator(`[data-testid="shell-pane"][data-pane-id="${id}"]`);
const activeKind = (page: Page, id: string) => paneEl(page, id).locator('[data-testid="shell-tab"][data-active]').getAttribute("data-kind");

test.beforeEach(async () => {
  await resetMock();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

// Its Projects tab draws as the app draws it: the package, in its page view.
test.beforeEach(async ({ page }) => {
  await nativePages(page);
});

test("a plugin surface picked in a pane's + opens as a tab in that pane", async ({ page }) => {
  await openShell(page);
  await paneEl(page, "p-2").getByTestId("pane-plus").click();
  await page.getByTestId("pane-plus-menu").locator('[data-kind="plugin.test-watcher.runs"]').click();
  await expect.poll(() => activeKind(page, "p-2")).toBe("plugin.test-watcher.runs");
  await expect(paneEl(page, "p-2").getByTestId("plugin-surface").getByRole("heading")).toHaveText("Test runs");

  // A thread's surface, from the thread's submenu in the other pane: linked to it, in that pane.
  await paneEl(page, "p-1").getByTestId("pane-plus").click();
  await page.getByTestId("plus-thread").hover();
  await page.getByTestId("plus-thread-surfaces").locator('[data-kind="plugin.hello.demo"]').click();
  await expect.poll(() => activeKind(page, "p-1")).toBe("plugin.hello.demo");
});
