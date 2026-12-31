import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { invokeAs, mockPost, mockUrl, resetMock, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { openPrsPage, pageIn } from "./prPages";
import { layoutState, paneNode, paneOf, paletteRun, tabOfKind, threadTab } from "./shell";
import { openLayout, PRS_TAB } from "./shell-pages";

/**
 * The Pull Requests page, which the app's own plugin draws (plugins/bundled/pull-requests), in its
 * tab against the mock daemon: what only a browser shows. The sections, counts, columns per width,
 * filters and row text are the plugin's own tests (plugins/bundled/pull-requests/test).
 */

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

/** Sizes the window so the page's pane (the only one) is `width` wide. */
async function paneWidth(page: Page, width: number): Promise<void> {
  const pane = paneOf(page, "p-1");
  const now = Math.round((await pane.boundingBox())?.width ?? 0);
  const vp = page.viewportSize() ?? { width: 1280, height: 800 };
  await page.setViewportSize({ width: vp.width + width - now, height: vp.height });
  await expect.poll(async () => Math.round((await pane.boundingBox())?.width ?? 0)).toBe(width);
}

const rows = (frame: FrameLocator) => frame.locator(".queue-row");

/** The user goes to the Pull Requests tab: the app hands its page the keyboard, which the cursor's row takes. */
async function goToTab(page: Page, frame: FrameLocator): Promise<void> {
  await tabOfKind(page, "prs").getByRole("tab").click();
  await expect(rows(frame).first()).toBeFocused();
}

/** Detail reads the mock has answered (a page's prefetch of pr.get is one). */
async function detailReads(): Promise<number> {
  const res = await fetch(`${mockUrl}/__mock/gh/calls`);
  return ((await res.json()) as Record<string, number>).GetPullRequestDetail ?? 0;
}

test("End and Home bring a long list's cursor row into view, the rows past the window drawn as it gets there", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockPost("gh/many-prs?count=150");
  const frame = await openPrsPage(page);
  await goToTab(page, frame);
  const inView = () => frame.locator("body").evaluate(() => {
    const row = document.activeElement;
    if (!row?.classList.contains("queue-row")) return false;
    const r = row.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight;
  });
  await page.keyboard.press("End");
  await expect.poll(inView).toBe(true);
  await expect(frame.locator(".queue-row:focus")).toContainText("#");
  const last = await frame.locator(".queue-row:focus").getAttribute("id");
  expect(await rows(frame).last().getAttribute("id")).toBe(last);
  await page.keyboard.press("Home");
  await expect.poll(inView).toBe(true);
  await expect(rows(frame).first()).toBeFocused();
});

test("the five cards sit in one row under the charts, and wrap in a narrow pane with none cut off", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const frame = await openPrsPage(page);
  const cards = frame.locator(".queue-groups button");
  await expect(cards).toHaveCount(5);
  const row = () => cards.evaluateAll((all) => {
    const boxes = all.map((c) => c.getBoundingClientRect());
    const nav = all[0]?.parentElement?.getBoundingClientRect();
    return {
      tops: new Set(boxes.map((b) => Math.round(b.top))).size,
      spread: Math.max(...boxes.map((b) => b.width)) - Math.min(...boxes.map((b) => b.width)),
      minWidth: Math.min(...boxes.map((b) => b.width)),
      cut: Math.max(...boxes.map((b) => b.right - (nav?.right ?? 0))),
    };
  });
  const wide = await row();
  expect(wide.tops).toBe(1);
  expect(wide.spread).toBeLessThan(1.5);
  // Under both charts.
  const below = await frame.locator("body").evaluate(() => {
    const charts = document.querySelector(".charts")?.getBoundingClientRect();
    const first = document.querySelector(".queue-groups button")?.getBoundingClientRect();
    return !!charts && !!first && first.top >= charts.bottom;
  });
  expect(below).toBe(true);
  // In a pane under 680px (as beside a pull request's pane): three a row, none cut off.
  await paneWidth(page, 600);
  await expect.poll(async () => (await row()).tops).toBe(2);
  const narrow = await row();
  expect(narrow.minWidth).toBeGreaterThan(150);
  expect(narrow.cut).toBeLessThanOrEqual(0.5);
});

test("in a narrow pane the tables drop columns instead of running past their right edge", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const frame = await openPrsPage(page);
  /** How far any cell of a row or heading reaches past its row's right edge (px), and the review table's columns. */
  const measure = () => frame.locator("body").evaluate(() => {
    let over = 0;
    for (const row of document.querySelectorAll(".queue-row, .queue-head")) {
      const right = row.getBoundingClientRect().right;
      for (const cell of row.children) over = Math.max(over, cell.getBoundingClientRect().right - right);
    }
    const head = document.querySelector(".queue-head");
    return { over, columns: [...(head?.children ?? [])].map((c) => c.textContent).join(",") };
  });
  const wide = await measure();
  expect(wide.columns).toContain("Diff");
  expect(wide.over).toBeLessThanOrEqual(0.5);
  await paneWidth(page, 600);
  await expect.poll(async () => (await measure()).columns).not.toContain("Diff");
  expect((await measure()).over).toBeLessThanOrEqual(0.5);
});

test("a chart's month shows its tooltip under the pointer, one at a time, and leaving clears it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const frame = await openPrsPage(page);
  const plots = frame.locator(".charts .plot");
  await expect(plots).toHaveCount(2);
  const tips = frame.locator(".chart-tip:visible");
  await plots.nth(0).locator("button").nth(3).hover();
  await expect(tips).toHaveCount(1);
  await expect(plots.nth(0).locator(".chart-tip")).toBeVisible();
  // The other chart marks the same month.
  await expect(plots.nth(1).locator("button.selected")).toHaveCount(1);
  // Inside its chart.
  const inside = await plots.nth(0).evaluate((plot) => {
    const tip = plot.querySelector(".chart-tip")?.getBoundingClientRect();
    const box = plot.getBoundingClientRect();
    return !!tip && tip.left >= box.left - 1 && tip.right <= box.right + 1;
  });
  expect(inside).toBe(true);
  await plots.nth(1).locator("button").nth(1).hover();
  await expect(tips).toHaveCount(1);
  await expect(plots.nth(1).locator(".chart-tip")).toBeVisible();
  await page.mouse.move(2, 2);
  await expect(tips).toHaveCount(0);
});

test("Enter on a row opens its pull request in the page's pane, shown", async ({ page }) => {
  const frame = await openPrsPage(page);
  await goToTab(page, frame);
  await page.keyboard.press("ArrowDown");
  const second = (await rows(frame).nth(1).getAttribute("aria-description"))?.split(",")[0] ?? "";
  const number = second.split("#")[1] ?? "";
  expect(number).not.toBe("");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-testid="shell-tab"][data-kind="pullrequest"]')).toHaveText(`#${number}`);
  const detail = await pageIn(page, "p-1");
  await expect(detail.locator(".detail-nav .diff")).toBeVisible();
  // The user's own key opened it: its page takes the keyboard from the list it covers.
  await expect.poll(() => detail.locator("body").evaluate(() => document.hasFocus())).toBe(true);
});

test("the sidebar's Pull Requests row gives the page it shows the keyboard, its keys at once", async ({ page }) => {
  await nativePages(page);
  await openLayout(page, paneNode("p-1", [threadTab("s-1")]), "p-1");
  await expect(page.locator('[data-testid="thread-pane"][data-thread-id="s-1"]')).toBeVisible();
  await page.getByTestId("nav-pullrequests").click();
  const frame = await pageIn(page, "p-1");
  await expect(rows(frame).first()).toBeVisible();
  await expect.poll(() => frame.locator("body").evaluate(() => document.hasFocus())).toBe(true);
  // The cursor's row has the keyboard, or would have had it had the row taken it that early (drawn
  // yet, and WebKit letting the frame's focus() through): either way the first arrow goes on from it.
  await page.keyboard.press("ArrowDown");
  await expect(rows(frame).nth(1)).toBeFocused();
});

test("a plugin chosen for the Pull Requests page draws it in place of the app's own", async ({ page }) => {
  await devPlugin("/Users/dev/src/other-list", {
    "plugin.json": JSON.stringify({ name: "other-list", protocol: 2, version: "1.0.0", surfaces: [{ id: "list", title: "List", icon: "list", scope: "global", provides: "prs", entry: "ui/index.html" }] }),
    "ui/index.html": "<!doctype html><title>Other</title><h1>Another list</h1>",
  });
  await mockPost("settings/external?plugins.pull_requests_view=plugin.other-list.list");
  await nativePages(page);
  await openLayout(page, paneNode("p-1", [PRS_TAB]), "p-1");
  await expect((await pageIn(page, "p-1")).locator("h1")).toHaveText("Another list");
});

test("the palette's Show Pull Requests and the CLI's pr.dashboard.open draw the page in its tab", async ({ page }) => {
  await nativePages(page);
  await openLayout(page, paneNode("p-1", [threadTab("s-1")]), "p-1");
  await expect(page.locator('[data-testid="thread-pane"][data-thread-id="s-1"]')).toBeVisible();
  await paletteRun(page, "Show Pull Requests", "pr.dashboard.open");
  await expect(rows(await pageIn(page, "p-1")).first()).toBeVisible();

  // The CLI's (the user's, outside a thread) shows the space's one Pull Requests tab again.
  await page.locator('[data-testid="shell-tab"][data-kind="thread"] [role="tab"]').click();
  await expect(page.locator('[data-testid="thread-pane"][data-thread-id="s-1"]')).toBeVisible();
  expect((await invokeAs("", "pr.dashboard.open")).ok).toBe(true);
  await expect(rows(await pageIn(page, "p-1")).first()).toBeVisible();
  const kinds = async () => {
    const root = (await layoutState()).spaces[0]?.root;
    return root?.t === "pane" ? root.tabs.map((t) => String(t.kind)) : [];
  };
  await expect.poll(kinds).toEqual(["thread", "prs"]);
});

test("a pointer resting on a row reads its detail once; a sweep across the table reads at most the row it ends on", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const frame = await openPrsPage(page);
  const box = async (n: number) => {
    const b = await rows(frame).nth(n).boundingBox();
    if (!b) throw new Error(`row ${String(n)} is not on screen`);
    return b;
  };
  const count = await rows(frame).count();
  const first = await box(0);
  const last = await box(Math.min(count - 1, 9));
  const before = await detailReads();
  await page.mouse.move(first.x + 200, first.y + 5);
  await page.mouse.move(last.x + 200, last.y + 5, { steps: 12 });
  await page.mouse.move(last.x + 200, 5); // off the table
  // Longer than the dwell, for what must not have started.
  await page.waitForTimeout(350);
  expect((await detailReads()) - before).toBeLessThanOrEqual(1);

  const swept = await detailReads();
  const third = await box(2);
  await page.mouse.move(third.x + 200, third.y + 5, { steps: 4 });
  await expect.poll(detailReads).toBe(swept + 1);
  await page.mouse.move(first.x + 200, 5);
  await page.mouse.move(third.x + 200, third.y + 5, { steps: 4 });
  await page.waitForTimeout(350);
  expect(await detailReads()).toBe(swept + 1); // warm now
});
