import { expect, test, type Page } from "@playwright/test";
import { CF, invokeAs, mockPost, openApp, resetMock, row, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * SHOTS=<dir>: a File tab's menu with the switch to the original and back, the original that it
 * switches to, and the toast when the text typed in the original has to stay there, in both schemes. What the switch does is in
 * bundled-file-viewer-edit.spec.ts and FileView.test.tsx.
 */
const FILE = `${CF}/config.toml`;
const viewer = (page: Page) => page.frameLocator(SHOWN_PAGE);
const writeDisk = (text: string) => mockPost(`fs/write?path=${encodeURIComponent(FILE)}&text=${encodeURIComponent(text)}`);

test.beforeEach(async () => {
  await resetMock();
  await mockPost("thread?state=idle"); // s-r1, in the project
  await writeDisk("port = 3000\nhost = \"localhost\"\n");
});

/** The tab's menu, open. */
async function menu(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "config.toml" }).click({ button: "right" });
  await expect(page.getByTestId("shell-tab-menu")).toBeVisible();
  // Off the tab, whose tooltip would cover the menu.
  await page.mouse.move(1000, 600);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
}

for (const scheme of ["dark", "light"] as const) {
  test.describe(`switch shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.skip(!process.env.SHOTS, "SHOTS=<dir>");
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png`, animations: "disabled" });

    test("the menu, the original, and the edits that stay in it", async ({ page }) => {
      await nativePages(page);
      await openApp(page);
      await row(page, "s:s-r1").click();
      expect(await invokeAs("s-r1", "file.open", { path: FILE })).toMatchObject({ ok: true });
      await expect(viewer(page).locator('[data-line="1"]').first()).toContainText("port = 3000");
      await menu(page);
      await shot(page, "switch-menu");
      await page.getByTestId("shell-tab-menu").getByRole("menuitem", { name: "Switch to Original" }).click();
      const file = page.getByTestId("file-tab");
      await expect(file.locator('[data-content] [data-line="1"]')).toContainText("port = 3000");
      await shot(page, "switch-original");

      const line = file.locator('[data-content][contenteditable="true"] [data-line="1"]');
      await file.getByTestId("file-edit").click();
      await line.click();
      await page.keyboard.press("End");
      for (let n = 0; n < "3000".length; n++) await page.keyboard.press("Backspace");
      await page.keyboard.type("8080");
      await expect(file.getByTestId("file-edit-status")).toHaveText("Unsaved");
      await menu(page);
      await shot(page, "switch-menu-original");
      await page.keyboard.press("Escape");

      await writeDisk("port = 4000\nhost = \"localhost\"\n");
      await file.getByTestId("file-refresh").click();
      await expect(file.getByTestId("file-conflict")).toContainText("Changed on disk");
      await menu(page);
      await page.getByTestId("shell-tab-menu").getByRole("menuitem", { name: "Switch to Built-in" }).click();
      await expect(page.locator("[data-sonner-toast]").filter({ hasText: "The edits stay in the original" })).toBeVisible();
      await expect(file.getByTestId("file-edit-status")).toHaveText("Unsaved");
      await shot(page, "switch-kept");
    });
  });
}
