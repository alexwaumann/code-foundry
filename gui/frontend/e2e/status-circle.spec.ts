import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock, row } from "./fixtures";

/**
 * The working and waiting circle (components/status/StatusCircle.tsx, docs/notes/working-circle.md):
 * what only a real browser shows, the compiled turn (index.css --animate-status-*) and that it
 * keeps turning under prefers-reduced-motion. Which mark goes where is vitest's.
 */

test.beforeEach(async () => {
  await resetMock();
});

async function openStreaming(page: Page): Promise<void> {
  await mockPost("thread?state=streaming");
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(page.getByTestId("thread-working")).toBeVisible();
}

/** The circle's running animations (name, duration in ms, iterations); null when the element went (a remount), to poll again. */
function turns(circle: Locator): Promise<{ name: string; duration: number; iterations: number }[] | null> {
  return circle.evaluate((el) =>
    el.isConnected
      ? el.getAnimations().map((a) => {
          const t = a.effect?.getComputedTiming();
          return { name: (a as CSSAnimation).animationName, duration: Number(t?.duration ?? 0), iterations: t?.iterations ?? 0 };
        })
      : null,
  );
}

test("the working circle turns once in 5s and the waiting one in 11s, forever", async ({ page }) => {
  await mockPost("live-count");
  await openStreaming(page);
  const working = page.getByTestId("thread-working").locator('svg[data-status-circle="working"]');
  // Polled: the live header mounts its circle again as the thread view settles.
  await expect.poll(() => turns(working)).toEqual([{ name: "cf-status-turn", duration: 5000, iterations: Infinity }]);
  // The box does not move: the turn is a transform on the icon's own fixed size.
  expect(await working.evaluate((el) => getComputedStyle(el).width)).toBe("14px");
  const waiting = page.getByTestId("thread-list").locator('svg[data-status-circle="waiting"]').first();
  await expect.poll(() => turns(waiting)).toEqual([{ name: "cf-status-turn", duration: 11000, iterations: Infinity }]);
});

test("under prefers-reduced-motion the circle still turns: it says something is running", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openStreaming(page);
  const working = page.getByTestId("thread-working").locator('svg[data-status-circle="working"]');
  await expect.poll(() => turns(working)).toEqual([{ name: "cf-status-turn", duration: 5000, iterations: Infinity }]);
});
