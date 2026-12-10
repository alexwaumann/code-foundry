import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

/**
 * The arrival tilt (docs/notes/arrival-tilt.md), what only a browser shows: the stylesheet's
 * animation running on the icon once, with Reduce motion on, and not again after a reload. When
 * something arrives and which element tilts in each place are vitest's (src/lib/arrivals.test.ts,
 * src/stores/arrivals.test.tsx, src/components/sidebar/arrivalTilt.test.tsx,
 * src/components/notifications/NotificationBellTilt.test.tsx).
 */

test.beforeEach(async () => {
  await resetMock();
});

/** The arrival tilt's animations on the page: where each runs and its timing. */
function tilts(page: Page): Promise<{ testId: string | null; iterations: number; duration: number }[]> {
  return page.evaluate(() =>
    document
      .getAnimations()
      .filter((a): a is CSSAnimation => a instanceof CSSAnimation && a.animationName === "cf-arrival-tilt")
      .map((a) => {
        const t = a.effect?.getComputedTiming();
        const el = a.effect instanceof KeyframeEffect ? a.effect.target : null;
        return { testId: el?.getAttribute("data-testid") ?? null, iterations: Number(t?.iterations), duration: Number(t?.duration) };
      }),
  );
}

test("a thread entering Needs you tilts its icon once, with Reduce motion on, and a reload does not replay it", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openApp(page);
  await mockPost("thread/status?id=s-1&status=busy");
  const row = page.locator('[data-row-key="s:s-1"]');
  await expect(row).toHaveAttribute("data-section", "working");
  expect(await tilts(page)).toEqual([]);
  await mockPost(`thread/status?id=s-1&status=attention&reason=${encodeURIComponent("question: Which?")}`);
  await expect(row).toHaveAttribute("data-section", "needs");
  expect(await tilts(page)).toEqual([{ testId: "row-ask-icon", iterations: 1, duration: 1400 }]);
  // It ends on its own and does not start again.
  // Only the tilt: a working thread's status mark turns without end, so it never finishes.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a instanceof CSSAnimation && a.animationName === "cf-arrival-tilt")
        .map((a) => a.finished.catch(() => undefined)),
    ).then(() => undefined),
  );
  expect(await tilts(page)).toEqual([]);
  await page.reload();
  await expect(page.locator('[data-row-key="s:s-1"]')).toHaveAttribute("data-section", "needs");
  expect(await tilts(page)).toEqual([]);
});
