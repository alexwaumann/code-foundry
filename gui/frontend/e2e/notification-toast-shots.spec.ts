import { expect, test } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

/**
 * The arrival toasts (docs/notes/notifications-3-bell.md): screenshots only. What a toast's
 * corner does is tested in src/stores/notificationToasts.test.ts and notifications.spec.ts.
 * SHOTS=<dir> saves the window's bottom right corner with the GitHub cards' toasts
 * (POST /__mock/notifications/github), in both schemes (WebKit, 1280x800 at 2x).
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`notification toast shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("the arrival toasts", async ({ page }) => {
      await openApp(page);
      await mockPost("notifications/github");
      await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
      // The pointer over the stack: it spreads out and its timers hold.
      await page.mouse.move(1180, 750);
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/notification-toasts-${scheme}.png`, clip: { x: 840, y: 380, width: 440, height: 420 } });
    });
  });
}
