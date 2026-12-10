import { expect, test } from "@playwright/test";
import { infoCardOff, mockPost, openApp, resetMock, row } from "./fixtures";

/**
 * The Compact chip and row (docs/notes/compact-button.md) over the mock's "Fix stale PR badge"
 * with a 412K context. The rule is unit-tested in src/lib/compact.test.ts, the chip and the row
 * in ThreadComposer.test.tsx and ThreadInfoCard.test.tsx. Left here: a real double click through
 * the daemon's streams, and the chip's place among its siblings.
 */

test.beforeEach(async () => {
  await resetMock();
  // The card off for threads never toggled (on by default), so its toggle shows it.
  await infoCardOff();
});

test("dark: a double click on the chip compacts once and the row and chip go", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await mockPost("thread?state=idle");
  await mockPost("thread/cache?id=s-r1&tokens=412000");
  await openApp(page);
  await row(page, "s:s-r1").click();
  await page.getByTestId("thread-info-toggle").click();
  const chip = page.getByTestId("thread-compact");
  const cardRow = page.getByTestId("ti-compact");
  await expect(chip).toHaveText("Compact · 412K");
  await expect(cardRow).toBeVisible();
  const permission = await page.getByTestId("thread-permission-mode").boundingBox();
  const box = await chip.boundingBox();
  expect(box && permission && box.x >= permission.x + permission.width && box.y === permission.y && box.height === permission.height).toBe(true);

  await chip.dblclick();
  await expect(page.getByTestId("thread-compaction")).toHaveCount(1);
  await expect(chip).toHaveCount(0);
  await expect(cardRow).toHaveCount(0);
  await expect(page.getByTestId("thread-timeline").getByText("/compact", { exact: true })).toHaveCount(1);
});
