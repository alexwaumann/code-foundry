import { expect, test } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

/**
 * The bell's GitHub review cards (docs/notes/notifications-github.md): screenshots only. Which
 * card offers which button, and the thread it names, is tested in Go
 * (internal/daemon/github_notifications_review_test.go). SHOTS=<dir> saves the open bell with the
 * four GitHub cards (POST /__mock/notifications/github), in both schemes (WebKit, 1280x800 at 2x).
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`review bell shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("the bell's GitHub cards", async ({ page }) => {
      await openApp(page);
      await mockPost("notifications/github?quiet=1");
      await page.getByTestId("notification-bell").click();
      await expect(page.getByTestId("notification-card").filter({ hasText: "Review again" })).toBeVisible();
      await page.waitForTimeout(400);
      await page.getByTestId("notification-popover").screenshot({ path: `${String(process.env.SHOTS)}/review-bell-${scheme}.png` });
    });
  });
}
