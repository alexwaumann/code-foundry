import { expect, test, type Page } from "@playwright/test";
import { mockUrl, originalPrViews, resetMock } from "./fixtures";
import { openPrsTab } from "./shell-pages";

/**
 * Opening a pull request with nothing cached: what only a real pointer shows, the dwell over
 * the Pull Requests page's rows under a moving or scrolling list. The seeded view, the caps and
 * the abort: src/components/pr/PullRequestSurface.seed.test.tsx and
 * src/stores/prPrefetch.test.ts.
 */

test.beforeEach(async () => {
  await resetMock();
  await originalPrViews();
});

/** Detail reads the mock has answered. */
async function detailReads(): Promise<number> {
  const res = await fetch(`${mockUrl}/__mock/gh/calls`);
  return ((await res.json()) as Record<string, number>).GetPullRequestDetail ?? 0;
}

/** Longer than the dwell, for what must not have started. */
const pastDwell = (page: Page) => page.waitForTimeout(350);

const rowsOf = (page: Page) => page.getByTestId("prs-list").locator("[data-nav-key]");

test("a pointer resting on a row reads its detail once; a sweep across the table reads at most the row it ends on", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openPrsTab(page);
  const before = await detailReads();

  const count = await rowsOf(page).count();
  const first = await rowsOf(page).first().boundingBox();
  const last = await rowsOf(page).nth(Math.min(count - 1, 9)).boundingBox();
  if (!first || !last) throw new Error("no rows on screen");
  await page.mouse.move(first.x + 200, first.y + 5);
  await page.mouse.move(last.x + 200, last.y + 5, { steps: 12 });
  await page.mouse.move(last.x + 200, 5); // off the table
  await pastDwell(page);
  expect((await detailReads()) - before).toBeLessThanOrEqual(1);

  const swept = await detailReads();
  await rowsOf(page).nth(2).hover();
  await expect.poll(detailReads).toBe(swept + 1);
  await page.mouse.move(first.x + 200, 5);
  await rowsOf(page).nth(2).hover();
  await pastDwell(page);
  expect(await detailReads()).toBe(swept + 1); // warm now
});

// Rows scrolling under a still pointer reading nothing: src/stores/prPrefetch.test.ts ("scrolling").
