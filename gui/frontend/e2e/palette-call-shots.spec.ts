import { expect, test } from "@playwright/test";
import { openApp, resetMock } from "./fixtures";

/**
 * SHOTS=<dir> saves the palette with "focus pane" and with "thread" typed, in both schemes: the
 * grey call beside each row is the one a key or the CLI runs (`pane.focus left`, `thread.next done`).
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`palette call shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("focus pane typed in the palette", async ({ page }) => {
      await openApp(page);
      await page.keyboard.press("Meta+k");
      await page.keyboard.type("focus pane");
      await expect(page.getByText("Focus Pane Left")).toBeVisible();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/palette-focus-pane-${scheme}.png` });
    });

    test("thread typed in the palette", async ({ page }) => {
      await openApp(page);
      await page.keyboard.press("Meta+k");
      await page.keyboard.type("thread");
      await expect(page.getByText("Previous Thread")).toBeVisible();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/palette-thread-${scheme}.png` });
    });
  });
}
