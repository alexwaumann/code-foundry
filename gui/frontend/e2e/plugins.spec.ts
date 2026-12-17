import { expect, test } from "@playwright/test";
import { openApp, resetMock, row } from "./fixtures";
import { activeOfKind } from "./shell-surfaces";

test.beforeEach(async () => {
  await resetMock();
});

// Settings → Plugins' rows, groups, menus, pid, env names, last error, logs, the consent's title
// and text, Cancel and Enable: src/components/plugin/settings/PluginsPage.test.tsx and
// src/components/plugin/ConsentDialog.test.tsx. Here the flow across routes once it is enabled.
test("Settings → Plugins: a plugin's surface opened from its row closes Settings and shows live beside the thread", async ({ page }) => {
  await openApp(page);
  await row(page, "s:s-3").click();
  await page.keyboard.press("Meta+,");
  await page.getByTestId("settings-nav-plugins").click();
  const acme = page.getByTestId("plugin-row-settings").and(page.locator('[data-plugin="acme-data"]'));
  await acme.getByTestId("plugin-switch").click();
  await page.getByTestId("consent-dialog").getByTestId("consent-enable").click();
  await expect(acme.getByTestId("plugin-switch")).toBeChecked();
  await acme.getByTestId("plugin-row-menu").click();
  await page.getByTestId("plugin-menu-surface-access").click();
  await expect(page.getByTestId("settings-page")).toHaveCount(0);
  await expect(activeOfKind(page, "plugin.acme-data.access")).toHaveCount(1);
  await expect(page.getByTestId("plugin-surface").getByRole("heading")).toHaveText("Data access");
});
