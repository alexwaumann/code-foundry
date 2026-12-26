import { expect, test, type Page } from "@playwright/test";
import { bundledPlugin, devPlugin } from "./devPlugin";
import { CF, invokeAs, mockPost, openApp, resetMock, row, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * SHOTS=<dir>: a thread's request to edit a file, text typed in it, and a save whose thread was
 * not told, in the app's own File tab and in the bundled file viewer, in both schemes. What they
 * do is in bundled-file-viewer-edit.spec.ts and file-request.spec.ts.
 */
const FILE = `${CF}/config.toml`;
const NOTE = "Set the port to 8080, the one the proxy expects";
const viewer = (page: Page) => page.frameLocator(SHOWN_PAGE);

test.beforeEach(async () => {
  await resetMock();
  await mockPost("thread?state=idle"); // s-r1, in the project
  await mockPost(`fs/write?path=${encodeURIComponent(FILE)}&text=${encodeURIComponent("port = 3000\nhost = \"localhost\"\n")}`);
});

async function ask(): Promise<void> {
  expect(await invokeAs("s-r1", "file.open", { path: FILE, edit: "true", line: "1", note: NOTE })).toMatchObject({ ok: true });
}

/**
 * Another thread asks in s-r1's tab, and is gone by the time the user saves: the tab stays s-r1's,
 * and the save cannot tell the thread that asked.
 */
async function askAndGo(): Promise<void> {
  expect(await invokeAs("s-r1", "file.open", { path: FILE })).toMatchObject({ ok: true });
  expect(await invokeAs("s-1", "file.open", { path: FILE, edit: "true", line: "1", note: NOTE })).toMatchObject({ ok: true });
}

/** Types the port the note asks for over the one on the first line, where the editor has the keyboard. */
async function port(page: Page): Promise<void> {
  await page.keyboard.press("End");
  for (let n = 0; n < "3000".length; n++) await page.keyboard.press("Backspace");
  await page.keyboard.type("8080");
}

for (const scheme of ["dark", "light"] as const) {
  test.describe(`edit shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.skip(!process.env.SHOTS, "SHOTS=<dir>");
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });

    test("the original", async ({ page }) => {
      await openApp(page);
      await row(page, "s:s-r1").click();
      await ask();
      const tab = page.getByTestId("file-tab");
      await expect(page.getByTestId("file-request")).toContainText(NOTE);
      await expect(tab.locator('[data-content][contenteditable="true"] [data-line="1"]')).toHaveText("port = 3000");
      await shot(page, "original-request");
      await tab.locator('[data-content][contenteditable="true"] [data-line="1"]').click();
      await port(page);
      await expect(page.getByTestId("file-edit-status")).toHaveText("Unsaved");
      await expect(page.getByTestId("tab-unsaved")).toBeVisible();
      await shot(page, "original-unsaved");
    });

    test("the bundled file viewer", async ({ page }) => {
      await devPlugin("/Users/dev/src/file-viewer", bundledPlugin("file-viewer"));
      await mockPost("settings/external?plugins.file_view=plugin.file-viewer.file");
      await nativePages(page);
      await openApp(page);
      await row(page, "s:s-r1").click();
      await ask();
      await expect(viewer(page).locator(".request")).toContainText(NOTE);
      await expect(viewer(page).locator('[data-content][contenteditable="true"] [data-line="1"]')).toHaveText("port = 3000");
      await shot(page, "plugin-request");
      await viewer(page).locator('[data-content][contenteditable="true"] [data-line="1"]').click();
      await port(page);
      await expect(viewer(page).locator(".edit-status")).toHaveText("Unsaved");
      await expect(page.getByTestId("tab-unsaved")).toBeVisible();
      await shot(page, "plugin-unsaved");
    });

    test("the original, untold", async ({ page }) => {
      await openApp(page);
      await row(page, "s:s-r1").click();
      await askAndGo();
      const tab = page.getByTestId("file-tab");
      await tab.locator('[data-content][contenteditable="true"] [data-line="1"]').click();
      await port(page);
      await mockPost("thread/forget?id=s-1");
      await page.getByTestId("file-request-tell").click();
      await expect(page.getByTestId("file-edit-failed")).toContainText("was not told");
      await shot(page, "original-untold");
    });

    test("the bundled file viewer, untold", async ({ page }) => {
      await devPlugin("/Users/dev/src/file-viewer", bundledPlugin("file-viewer"));
      await mockPost("settings/external?plugins.file_view=plugin.file-viewer.file");
      await nativePages(page);
      await openApp(page);
      await row(page, "s:s-r1").click();
      await askAndGo();
      await viewer(page).locator('[data-content][contenteditable="true"] [data-line="1"]').click();
      await port(page);
      await mockPost("thread/forget?id=s-1");
      await viewer(page).getByRole("button", { name: "Save and tell thread" }).click();
      await expect(viewer(page).locator(".band.error")).toContainText("was not told");
      await shot(page, "plugin-untold");
    });
  });
}
