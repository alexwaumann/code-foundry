import { expect, test, type Page } from "@playwright/test";
import { openApp, resetMock } from "./fixtures";

/**
 * A plugin's skills in Settings → Plugins: screenshots only. What the section shows and which
 * command a switch runs are unit-tested (src/components/plugin/settings/PluginSkills.test.tsx).
 * SHOTS=<dir> saves Test Watcher's open row, whose skills the mock seeds (one turned off), in
 * both schemes (WebKit, 1280x800 at 2x).
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`plugin skills shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = async (page: Page, name: string) => {
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });
    };

    test("Test Watcher's open row", async ({ page }) => {
      await openApp(page);
      await page.keyboard.press("Meta+Comma");
      await expect(page.getByTestId("settings-sheet")).toHaveCSS("opacity", "1");
      await page.getByTestId("settings-nav-plugins").click();
      const row = page.locator('[data-testid="plugin-row-settings"][data-plugin="test-watcher"]');
      await row.getByTestId("catalog-chevron").click();
      await expect(row.getByTestId("catalog-details")).toBeVisible();
      await shot(page, "plugin-skills");
    });
  });
}
