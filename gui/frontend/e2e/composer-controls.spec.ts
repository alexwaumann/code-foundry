import { expect, test, type Page } from "@playwright/test";
import { composeProject, invocations, mockPost, openApp, resetMock, row } from "./fixtures";
import { paneNode, paneOf, rowNode } from "./shell";
import { openLayout, PROJECTS_TAB, sizePane } from "./shell-pages";
import { nativePages } from "./page-port";

/**
 * The composers' model pill and its popover (components/compose/ModelControls.tsx). Which
 * value each pick sends, the stop order and words, staying open, closing and the disabled
 * pill are vitest's (ModelControls.test.tsx, the composers' tests); the keyboard walk through
 * the new-thread composer is compose.spec.ts's. Left here: where the popover lands in a narrow
 * pane, a pick going through the daemon while it stays open, and the prompt taking the
 * keyboard back. SHOTS=<dir> saves both composers with it closed and open, in both schemes.
 */

const THREAD_PANE = "p-t";

test.beforeEach(async () => {
  await resetMock();
});

// Its Projects tab draws as the app draws it: the package, in its page view.
test.beforeEach(async ({ page }) => {
  await nativePages(page);
});

/** Thread s-r1 in a pane of `width` px beside the Projects page. */
async function narrowThread(page: Page, width: number): Promise<void> {
  await mockPost("thread?state=idle");
  await openLayout(page, rowNode([paneNode("p-1", [PROJECTS_TAB]), paneNode(THREAD_PANE, [{ id: "t-s-r1", kind: "thread", thread: "s-r1" }])], [0.55, 0.45]), THREAD_PANE);
  await expect(paneOf(page, THREAD_PANE).getByTestId("thread-controls")).toBeVisible();
  await sizePane(page, THREAD_PANE, width);
}

test("in a 480px pane the popover hangs from the pill's right edge, inside the pane; a pick goes through and it stays open", async ({ page }) => {
  await narrowThread(page, 480);
  const pane = paneOf(page, THREAD_PANE);
  const pill = pane.getByTestId("thread-controls");
  await pill.click();
  const popover = page.getByTestId("thread-controls-popover");
  await expect(popover).toBeVisible();
  const [p, b, w] = await Promise.all([pill.boundingBox(), popover.boundingBox(), pane.boundingBox()]);
  if (!p || !b || !w) throw new Error("no boxes");
  expect(Math.round(b.width)).toBe(340);
  expect(Math.abs(b.x + b.width - (p.x + p.width))).toBeLessThanOrEqual(1);
  expect(b.x).toBeGreaterThanOrEqual(w.x);
  // Above or below the pill, never over it.
  expect(b.y + b.height <= p.y || b.y >= p.y + p.height).toBe(true);

  await popover.getByRole("radio", { name: "Sonnet 5.5" }).click();
  await expect.poll(async () => (await invocations()).some((i) => i.name === "thread.edit" && i.args.model === "claude-sonnet-5-5[1m]")).toBe(true);
  await expect(pill).toHaveAccessibleName(/^Model: Sonnet 5\.5,/);
  await expect(popover).toBeVisible();
  await expect(popover.getByRole("radio", { name: "Sonnet 5.5" })).toHaveAttribute("aria-checked", "true");

  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable && document.activeElement.closest('[data-testid="thread-composer"]') !== null)).toBe(true);
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`composer controls shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = async (page: Page, name: string) => {
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });
    };

    test("the new-thread composer", async ({ page }) => {
      await openApp(page);
      await composeProject(page);
      await shot(page, "new-thread");
      await page.getByTestId("composer-controls").click();
      await expect(page.getByTestId("composer-controls-popover")).toBeVisible();
      await shot(page, "new-thread-open");
    });

    test("the in-thread composer", async ({ page }) => {
      await mockPost("thread?state=idle");
      await openApp(page);
      await row(page, "s:s-r1").click();
      await expect(page.getByTestId("thread-controls")).toBeVisible();
      await shot(page, "in-thread");
      await page.getByTestId("thread-controls").click();
      await expect(page.getByTestId("thread-controls-popover")).toBeVisible();
      await shot(page, "in-thread-open");
    });

    test("a 480px pane", async ({ page }) => {
      await narrowThread(page, 480);
      await paneOf(page, THREAD_PANE).getByTestId("thread-controls").click();
      await expect(page.getByTestId("thread-controls-popover")).toBeVisible();
      await shot(page, "narrow-open");
    });
  });
}
