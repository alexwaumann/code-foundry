import { expect, test, type Page } from "@playwright/test";
import { invokeAs, resetMock, threadsOpenAsTabs } from "./fixtures";
import { layoutState, openShellApp, paneNode, paneOf, seedLayout, tabOfKind, threadTab, type LayoutNode } from "./shell";

/**
 * The Usage page as a tab, one per space, as the Pull Requests page is (prs.spec.ts): the status
 * row's chart button and usage.open open it, and usage.open takes a place. Its numbers:
 * usage-page.spec.ts.
 */

test.beforeEach(async () => {
  await resetMock();
  // A spec about tabs beside a thread's: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

const chartButton = (page: Page) => page.getByTestId("status-usage");
const usagePage = (page: Page) => page.getByTestId("usage-page");

/** The kinds of the tabs in each pane, in layout order. */
async function panes(): Promise<string[][]> {
  const out: string[][] = [];
  const walk = (n: LayoutNode | null | undefined) => {
    if (!n) return;
    if (n.t === "pane") out.push(n.tabs.map((t) => String(t.kind)));
    else n.kids.forEach(walk);
  };
  walk((await layoutState()).spaces[0]?.root);
  return out;
}

// The button's pressed state follows the selection: src/components/sidebar/SidebarStatus.test.tsx.
test("the chart button opens the Usage page's tab in the focused pane; pressed again, it shows that tab", async ({ page }) => {
  await seedLayout(paneNode("p-1", [threadTab("s-1")]), "p-1");
  await openShellApp(page);
  await expect(page.locator('[data-testid="thread-pane"][data-thread-id="s-1"]')).toBeVisible();
  await chartButton(page).click();
  await expect(usagePage(page)).toBeVisible();
  await expect(chartButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(panes).toEqual([["thread", "usage"]]);
  // No sheet over the window: the page is the pane's, under its tab strip.
  await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(0);
  await expect(paneOf(page, "p-1").getByTestId("usage-page")).toBeVisible();

  await tabOfKind(page, "thread").locator('[role="tab"]').click();
  await expect(usagePage(page)).toHaveCount(0);
  await expect(chartButton(page)).toHaveAttribute("aria-pressed", "false");
  await chartButton(page).click();
  await expect(usagePage(page)).toBeVisible();
  await expect.poll(panes).toEqual([["thread", "usage"]]);
});

test("usage.open takes a place: right of a thread's tab, and a later one moves its one tab there", async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await seedLayout(paneNode("p-1", [threadTab("s-1")]), "p-1");
  await openShellApp(page);
  const opened = await invokeAs("", "usage.open", { beside: "t-s-1", edge: "right", focus: "true" });
  expect(opened.ok).toBe(true);
  expect(JSON.parse(opened.resultJson)).toEqual({ existing: false, focused: true });
  await expect(usagePage(page)).toBeVisible();
  await expect.poll(panes).toEqual([["thread"], ["usage"]]);
  // Right of the thread's pane: the page starts where it ends, as high.
  const paneWith = (inside: ReturnType<Page["locator"]>) => page.locator('[data-testid="shell-pane"]').filter({ has: inside });
  const thread = await paneWith(page.locator('[data-testid="thread-pane"][data-thread-id="s-1"]')).boundingBox();
  const usage = await paneWith(usagePage(page)).boundingBox();
  expect(usage && thread && Math.round(usage.x) >= Math.round(thread.x + thread.width) && Math.round(usage.height) === Math.round(thread.height)).toBe(true);

  const again = await invokeAs("", "usage.open", { outer: "left" });
  expect(JSON.parse(again.resultJson)).toMatchObject({ existing: true });
  await expect.poll(panes).toEqual([["usage"], ["thread"]]);
});

test("the page fills its pane, and its body scrolls inside it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await seedLayout(paneNode("p-1", [{ id: "t-usage", kind: "usage" }]), "p-1");
  await openShellApp(page);
  await expect(page.getByTestId("usage-page-model-row").first()).toBeVisible();
  const pane = await paneOf(page, "p-1").boundingBox();
  const body = await usagePage(page).boundingBox();
  expect(pane && body && Math.round(body.y + body.height) <= Math.round(pane.y + pane.height)).toBe(true);
  // The header stays where it is while the body scrolls.
  const header = usagePage(page).locator("h1");
  const before = await header.boundingBox();
  await usagePage(page).hover();
  await page.mouse.wheel(0, 400);
  await expect.poll(async () => (await header.boundingBox())?.y).toBe(before?.y);
});
