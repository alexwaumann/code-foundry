import { expect, test } from "@playwright/test";
import { openApp, resetMock } from "./fixtures";

/**
 * SHOTS=<dir> saves what the Themes page's Ask the model opens, in both schemes: a new thread's
 * composer in no project, filled in to ask for a theme, with the user's words typed after it.
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`theme ask shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("Ask the model on the Themes page", async ({ page }) => {
      await openApp(page);
      await page.keyboard.press("Meta+Comma");
      await page.getByTestId("settings-nav-appearance").click();
      await page.getByTestId(`choose-theme-${scheme}`).click();
      await expect(page.getByTestId("themes-page")).toBeVisible();
      await page.getByTestId("themes-ask").click();
      await expect(page.getByTestId("composer-prompt")).toHaveAttribute("data-value", /^Make a color theme/);
      await page.keyboard.type("warm dark, teal accent, quieter sidebar");
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/theme-ask-${scheme}.png` });
    });
  });
}
