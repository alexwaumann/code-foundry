import { expect, test, type Page } from "@playwright/test";
import { originalPrViews, resetMock } from "./fixtures";
import { openShellApp } from "./shell";
import { openPrBesidePage } from "./shell-pages";

/**
 * A description's task boxes: what only a browser shows, the box hanging in the list's
 * gutter with its hover ring, and a tick reaching the mock and coming back through the
 * detail. Who gets a box, what is sent, the optimistic state and the refusal:
 * src/components/pr/PrDescriptionTasks.test.tsx.
 */

const MANUAL = "resize a thread while it prints (manual)";

test.beforeEach(async () => {
  await resetMock();
  await originalPrViews();
});

/** #145 in its tab beside the Pull Requests page. */
async function openPr145(page: Page): Promise<void> {
  await openPrBesidePage(page, 145);
}

const box = (page: Page, name: string) => page.getByTestId("pr-description").getByRole("checkbox", { name });

test("the box hangs in the gutter, rings on hover, and a tick comes back from the daemon", async ({ page }) => {
  await openPr145(page);
  const manual = box(page, MANUAL);
  const b = await manual.boundingBox();
  const text = await page.getByTestId("pr-description").locator("li", { hasText: MANUAL }).evaluate((li) => {
    const range = document.createRange();
    range.selectNodeContents(li);
    const rects = [...range.getClientRects()].filter((r) => r.width > 40);
    return { left: Math.min(...rects.map((r) => r.left)), top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)) };
  });
  if (!b) throw new Error("no box");
  // Clear of the 3px hover ring.
  expect(b.x + b.width + 3).toBeLessThanOrEqual(text.left);
  expect(Math.abs(b.y + b.height / 2 - (text.top + text.bottom) / 2)).toBeLessThanOrEqual(3);

  await manual.hover();
  await expect(manual).not.toHaveCSS("box-shadow", "none");

  await manual.click();
  await expect(manual).toHaveAttribute("aria-checked", "true");
  await expect(manual).toHaveAttribute("aria-busy", "false");
  // Read again: this is the mock's body now, not the click's state.
  await openShellApp(page);
  await expect(box(page, MANUAL)).toHaveAttribute("aria-checked", "true");
});
