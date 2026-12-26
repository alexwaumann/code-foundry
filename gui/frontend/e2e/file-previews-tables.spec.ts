import { expect, test, type Page } from "@playwright/test";
import { CF, openApp, originalFileViews, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openThread } from "./shell";

/**
 * The CSV, JSON and JSON Lines previews. Parsing, sorting, the tree's keys, the meta and Copy
 * contents are vitest's (previews/data/*.test.ts, previews/DataPreviews.test.tsx); this file
 * keeps what only a browser shows: rows virtualized over a 1 MiB file, and the sticky header
 * and gutter while scrolling both ways.
 */

const file = (page: Page) => page.getByTestId("file-tab");

/** Opens a File tab beside the thread the way a path chip does (stores/filePanel.ts). */
async function openFile(page: Page, path: string): Promise<void> {
  await page.locator('[data-testid="shell-tab"][data-kind="thread"] [role="tab"]').click();
  const target = JSON.stringify({ project: "repo-cf", base: CF, path });
  await page.evaluate(`__cfModule("/src/stores/filePanel.ts").then((m) => m.openFileInPanel("current", ${target}))`);
  await expect(file(page)).toHaveAttribute("data-path", `${CF}/${path}`);
}

test.beforeEach(async () => {
  await resetMock();
  await originalFileViews();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

test("a 1 MiB CSV mounts a screenful of rows; the header and the gutter stay put while it scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await openApp(page);
  await openThread(page, "s-1");
  await openFile(page, "exports/big.csv");
  const grid = file(page).getByTestId("file-table");
  await expect(grid).toHaveAttribute("data-rows", "20800");
  await expect(file(page).getByTestId("file-meta")).toHaveText("20,800 rows · 7 columns · 1012 KB · CSV");
  expect(await grid.getByTestId("grid-row").count()).toBeLessThan(80);

  const header = grid.getByTestId("grid-header").first();
  const headerTop = (await header.boundingBox())?.y;
  await grid.evaluate((el) => {
    el.scrollTop = el.scrollHeight / 2;
    el.scrollLeft = 200;
  });
  // The rows near the middle are mounted, the first ones are not.
  await expect(grid.locator("[role=rowheader]", { hasText: /^10400$/ })).toBeVisible();
  await expect(grid.locator("[role=rowheader]", { hasText: /^1$/ })).toHaveCount(0);
  expect((await header.boundingBox())?.y).toBe(headerTop);
  const gridLeft = (await grid.boundingBox())?.x ?? 0;
  const gutter = grid.locator("[role=rowheader]", { hasText: /^10400$/ });
  expect(Math.round(((await gutter.boundingBox())?.x ?? 0) - gridLeft)).toBe(0);
});
