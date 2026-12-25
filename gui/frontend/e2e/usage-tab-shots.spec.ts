import { expect, test } from "@playwright/test";
import { openApp, resetMock, row } from "./fixtures";

/**
 * The Usage page: screenshots only. Its tab is tested in usage-tab.spec.ts, its numbers in
 * usage-page.spec.ts. SHOTS=<dir> saves the window with a thread open and the Usage page shown
 * from the status row's chart button, in both schemes (WebKit, 1280x800 at 2x).
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`usage shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("the Usage page beside a thread", async ({ page }) => {
      await openApp(page);
      await row(page, "s:s-1").click();
      await expect(page.locator('[data-testid="thread-pane"][data-thread-id="s-1"]')).toBeVisible();
      await page.getByTestId("status-usage").click();
      await expect(page.getByTestId("usage-page-model-row").first()).toBeVisible();
      // A sheet over the window (before the Usage page was a tab) is done fading in.
      if ((await page.getByTestId("usage-sheet").count()) > 0) await expect(page.getByTestId("usage-sheet")).toHaveCSS("opacity", "1");
      await page.mouse.move(1270, 790);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/usage-${scheme}.png` });
    });
  });
}
