import { expect, test, type Page } from "@playwright/test";
import { resetMock } from "./fixtures";
import { openPrBesideThread } from "./shell-pages";
import { openHeaderMenu } from "./shell-threads";

/**
 * Plugins ▸ in a thread's ⋯ and a pull request's ⋯: screenshots only. What the menus offer,
 * their order and what a pick runs are tested in vitest (components/plugins/PluginsSubmenu.test.tsx,
 * components/pr/PullRequestSurface.test.tsx, components/shell/tabPluginsMenu.test.tsx). SHOTS=<dir>
 * saves thread s-1 with #145 beside it, each menu open and then its Plugins submenu (where there is
 * one), in both schemes (WebKit, 1280x800 at 2x).
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`plugin menu shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = async (page: Page, name: string) => {
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });
    };

    test("the thread's ⋯", async ({ page }) => {
      await openPrBesideThread(page, "s-1", 145);
      const menu = await openHeaderMenu(page, page.locator('[data-pane-id="p-1"]'));
      await shot(page, "thread-menu");
      const plugins = menu.getByTestId("menu-plugins");
      if ((await plugins.count()) === 0) return;
      await plugins.hover();
      await expect(page.getByTestId("menu-plugins-commands")).toBeVisible();
      await shot(page, "thread-menu-plugins");
    });

    test("the pull request's ⋯", async ({ page }) => {
      await openPrBesideThread(page, "s-1", 145);
      await page.getByTestId("pr-menu-button").click();
      const menu = page.getByTestId("pr-menu");
      await expect(menu).toBeVisible();
      await shot(page, "pr-menu");
      const plugins = menu.getByTestId("pr-menu-plugins");
      if ((await plugins.count()) === 0) return;
      await plugins.hover();
      await expect(page.getByTestId("pr-menu-plugins-commands")).toBeVisible();
      await shot(page, "pr-menu-plugins");
    });

    test("the pull request tab's right-click menu", async ({ page }) => {
      await openPrBesideThread(page, "s-1", 145);
      await page.locator('[data-testid="shell-tab"][data-kind="pullrequest"]').click({ button: "right" });
      const menu = page.getByTestId("shell-tab-menu");
      await expect(menu).toBeVisible();
      await shot(page, "tab-menu");
      const plugins = menu.getByTestId("tab-menu-plugins");
      if ((await plugins.count()) === 0) return;
      await plugins.hover();
      await expect(page.getByTestId("tab-menu-plugins-commands")).toBeVisible();
      await shot(page, "tab-menu-plugins");
    });
  });
}
