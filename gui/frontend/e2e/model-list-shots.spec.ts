import { expect, test, type Page } from "@playwright/test";
import { composeProject, openApp, resetMock } from "./fixtures";

/**
 * The model registry where a user picks a model: screenshots only. The list, its order and the
 * defaults are tested in Go (internal/model, internal/store/settings) and vitest
 * (src/lib/models.test.ts). SHOTS=<dir> saves the composer's open model list and Settings ›
 * General's open Model dropdown, in both schemes (WebKit, 1280x800 at 2x).
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`model list shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = async (page: Page, name: string) => {
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });
    };

    test("the composer's model list", async ({ page }) => {
      await openApp(page);
      await composeProject(page);
      await page.getByTestId("composer-model").click();
      await expect(page.getByTestId("composer-model-list")).toBeVisible();
      await shot(page, "composer-models");
    });

    test("Settings › General's Model dropdown", async ({ page }) => {
      await openApp(page);
      await page.keyboard.press("Meta+Comma");
      await expect(page.getByTestId("settings-sheet")).toHaveCSS("opacity", "1");
      await shot(page, "settings-general");
      await page.locator('[data-setting="threads.default_model"] [data-slot="select-trigger"]').click();
      await expect(page.locator('[data-slot="select-content"]')).toBeVisible();
      await shot(page, "settings-models");
    });
  });
}
