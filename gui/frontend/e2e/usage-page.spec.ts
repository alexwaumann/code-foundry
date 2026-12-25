import { expect, test, type Page } from "@playwright/test";
import { openApp, resetMock } from "./fixtures";

/**
 * The Usage page (usage.open), in its tab, over the mock's usage buckets
 * (mock/usage.ts): two weeks of models from four families on s-1..s-4, an unpriced
 * claude-opus-4-1 on s-3, and a retired ledger with claude-opus-4-8 12 days ago, opus
 * 20, 33 and 60 days ago and <synthetic> ("Other") 5 days ago. The tab itself: usage-tab.spec.ts.
 */

test.beforeEach(async () => {
  await resetMock();
});

const button = (page: Page) => page.getByTestId("status-usage");

async function openUsage(page: Page) {
  await openApp(page);
  await expect(button(page)).toBeEnabled();
  await button(page).click();
  await expect(page.getByTestId("usage-page")).toBeVisible();
  await expect(page.getByTestId("usage-page-model-row").first()).toBeVisible();
}

// The range control (day slots, totals, cache savings, rows going out of range, persisting), the
// unpriced row, Other by id and the legend: src/components/usage/UsagePage.test.tsx; usageRange
// persisted: src/stores/persisted.test.ts.
test("the bucket strip ends with Cache savings, right-aligned at the strip's edge", async ({ page }) => {
  await openUsage(page);
  const savings = page.getByTestId("usage-page-cache-savings");
  await expect(savings).toContainText(/^Cache savings\$[\d,]+\.\d{2}$/);
  const strip = await page.getByTestId("usage-page-buckets").boundingBox();
  const cell = await savings.boundingBox();
  expect(Math.round((strip?.x ?? 0) + (strip?.width ?? 0) - ((cell?.x ?? 0) + (cell?.width ?? 0)))).toBe(0);
});

// Tokens / Cost, the axis and a day's tooltip: unit-tested in src/components/usage/UsagePage.test.tsx.
