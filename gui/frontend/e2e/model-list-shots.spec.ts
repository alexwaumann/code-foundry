import { expect, test, type Page } from "@playwright/test";
import { composeProject, mockPost, openApp, resetMock } from "./fixtures";

/**
 * The model registry and the reasoning levels where a user picks them: screenshots only. The
 * lists, their order, labels and the defaults are tested in Go (internal/model,
 * internal/store/settings) and vitest (src/lib/models.test.ts, src/lib/compose.test.ts).
 * SHOTS=<dir> saves the composer's open model pill, Settings › General's open Model and
 * Reasoning dropdowns and Settings › Ember's models section with its Worker reasoning
 * dropdown open, in both schemes (WebKit, 1280x800 at 2x).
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
      await page.getByTestId("composer-controls").click();
      await expect(page.getByTestId("composer-controls-popover")).toBeVisible();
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

    test("Settings › General's Reasoning dropdown", async ({ page }) => {
      await openApp(page);
      await page.keyboard.press("Meta+Comma");
      await expect(page.getByTestId("settings-sheet")).toHaveCSS("opacity", "1");
      await page.locator('[data-setting="threads.default_effort"] [data-slot="select-trigger"]').click();
      await expect(page.locator('[data-slot="select-content"]')).toBeVisible();
      await shot(page, "settings-reasoning");
    });

    test("Settings › Ember's models", async ({ page }) => {
      await mockPost("ember?enabled=true");
      await openApp(page);
      await page.keyboard.press("Meta+Comma");
      await expect(page.getByTestId("settings-sheet")).toHaveCSS("opacity", "1");
      await page.getByTestId("settings-nav-ember").click();
      await expect(page.getByTestId("settings-body")).toHaveAttribute("data-page", "ember");
      const worker = page.locator('[data-setting="ember.worker_effort"]');
      await worker.scrollIntoViewIfNeeded();
      await shot(page, "settings-ember");
      await worker.locator('[data-slot="select-trigger"]').click();
      await expect(page.locator('[data-slot="select-content"]')).toBeVisible();
      await shot(page, "settings-ember-reasoning");
    });
  });
}
