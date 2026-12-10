import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

/**
 * Settings → Plugins (docs/notes/plugins-page-redesign.md) against the mock's plugins and
 * fixture registry. Only what needs a browser: groups, rows, the switch, menus, search and
 * Update all are unit-tested in src/components/plugin/settings/PluginsPage.test.tsx.
 */

test.beforeEach(async () => {
  await resetMock();
});

async function openPlugins(page: Page) {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await page.getByTestId("settings-nav-plugins").click();
  await expect(page.getByTestId("plugin-row-settings").first()).toBeVisible();
}

test("no registry: the line's link opens Registries with the caret in the setting, and Escape keeps Settings open", async ({ page }) => {
  await mockPost("settings/external?plugins.registries=");
  await openPlugins(page);
  await page.getByTestId("plugin-browse-all").click();
  await page.getByTestId("registry-none-link").click();
  const dialog = page.getByTestId("plugin-registries");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-setting="plugins.registries"] input, [data-setting="plugins.registries"] textarea').first()).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("settings-page")).toBeVisible();
});
