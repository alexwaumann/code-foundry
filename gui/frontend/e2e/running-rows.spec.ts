import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock, row } from "./fixtures";

/**
 * A running row in a working thread (components/thread/Shimmer.tsx, docs/notes/running-rows.md):
 * what only a real browser shows, the compiled shimmer on a running row's label (and on the
 * live header's "Working") and that it keeps playing under prefers-reduced-motion. Which rows
 * get the running look, and that no spinner renders, is vitest's (rows.test.tsx, agentRows.test.tsx).
 */

test.beforeEach(async () => {
  await resetMock();
});

/** The streaming thread with `commands` started as running Bash calls after its streamed text. */
async function openRunning(page: Page, commands: readonly string[]): Promise<void> {
  await mockPost("thread?state=streaming");
  for (const c of commands) await mockPost(`thread/tool?command=${encodeURIComponent(c)}`);
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(page.getByTestId("thread-working")).toBeVisible();
}

/** An element's running animations (name, duration in ms, iterations, state); null when it went (a remount), to poll again. */
function animations(el: Locator): Promise<{ name: string; duration: number; iterations: number; state: string }[] | null> {
  return el.evaluate((e) =>
    e.isConnected
      ? e.getAnimations().map((a) => {
          const t = a.effect?.getComputedTiming();
          return { name: (a as CSSAnimation).animationName, duration: Number(t?.duration ?? 0), iterations: t?.iterations ?? 0, state: a.playState };
        })
      : null,
  );
}

test("under prefers-reduced-motion a running row's label still shimmers, and so does the live header's Working", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openRunning(page, ["go test ./internal/store/pr/..."]);
  const running = page.locator('[data-testid="thread-tool"][data-running="true"]');
  const label = running.locator('.lbl > .shimmer[data-shimmer="row"]');
  await expect(label).toHaveText("Running go test ./internal/store/pr/...");
  await expect.poll(() => animations(label)).toEqual([{ name: "cf-shimmer", duration: 2400, iterations: Infinity, state: "running" }]);
  // The band is the label's own background, clipped to its glyphs, in the theme's text tones;
  // the icon takes the theme's info tone.
  const look = await label.evaluate((el) => {
    const s = getComputedStyle(el);
    const root = getComputedStyle(document.documentElement);
    const probe = document.createElement("span");
    probe.style.color = root.getPropertyValue("--cf-info-text");
    document.body.append(probe);
    const info = getComputedStyle(probe).color;
    probe.remove();
    const icon = el.closest(".row")?.querySelector(".ico svg");
    return { clip: s.backgroundClip, image: s.backgroundImage.startsWith("linear-gradient"), iconColour: icon ? getComputedStyle(icon).color : "", info };
  });
  expect(look.clip).toBe("text");
  expect(look.image).toBe(true);
  expect(look.iconColour).toBe(look.info);
  const working = page.getByTestId("thread-working").locator('.shimmer[data-shimmer="head"]');
  await expect.poll(() => animations(working)).toEqual([{ name: "cf-shimmer", duration: 2000, iterations: Infinity, state: "running" }]);
});
