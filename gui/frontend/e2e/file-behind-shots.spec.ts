import { expect, test, type Page } from "@playwright/test";
import { CF, mockPost, openApp, openThreadChanges, originalFileViews, resetMock, row, threadsOpenAsTabs } from "./fixtures";

/**
 * The File tab's band for newer unsaved text of its file from another tab or window: screenshots
 * only. When it shows, and what Use theirs and Keep mine do, are src/stores/fileEditDaemon.test.ts's.
 * SHOTS=<dir> saves, in both schemes (WebKit, 1280x800 at 2x), the tab with its edits as it stayed
 * before, when nothing told it, and the band.
 */

const ENV = `${CF}/.env`;
const file = (page: Page) => page.getByTestId("file-tab");
const editor = (page: Page) => file(page).locator('[data-content][contenteditable="true"]');

/** What the daemon holds of .env, as the window reads it back. */
async function held(page: Page): Promise<string | null> {
  return page.evaluate(`Promise.all([__cfModule("/src/api/unsaved.ts"), __cfModule("/src/stores/context.ts")])
    .then(([u, c]) => u.readText(c.getUiContext(), ${JSON.stringify(ENV)}))
    .then((t) => t?.text ?? null)`);
}

/** Another window hands in newer text of .env over what the daemon holds. */
async function elsewhere(page: Page, text: string): Promise<void> {
  await page.evaluate(`Promise.all([__cfModule("/src/api/unsaved.ts"), __cfModule("/src/stores/context.ts")])
    .then(async ([u, c]) => {
      const ctx = c.getUiContext();
      const t = await u.readText(ctx, ${JSON.stringify(ENV)});
      await u.handInText(ctx, ${JSON.stringify(ENV)}, ${JSON.stringify(text)}, t.etag);
    })`);
}

test.beforeEach(async () => {
  await resetMock();
  await originalFileViews();
  await threadsOpenAsTabs();
  await mockPost(`fs/write?path=${encodeURIComponent(ENV)}&text=${encodeURIComponent("API_URL=https://api.example.com\nDEBUG=false\n")}`);
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`file behind shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/file-behind-${name}-${scheme}.png`, animations: "disabled" });

    test("the tab's edits, and newer ones from another window", async ({ page }) => {
      await openApp(page);
      await row(page, "s:s-1").click();
      await openThreadChanges(page);
      await page.evaluate(`__cfModule("/src/stores/filePanel.ts").then((m) => m.openFileInPanel("current", ${JSON.stringify({ project: "repo-cf", base: CF, path: ".env" })}))`);
      await file(page).getByTestId("file-edit").click();
      await editor(page).locator('[data-line="2"]').click();
      await page.keyboard.press("End");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("true");
      await expect.poll(() => held(page)).toBe("API_URL=https://api.example.com\nDEBUG=true\n");
      await shot(page, "before");
      await elsewhere(page, "API_URL=https://staging.example.com\nDEBUG=false\n");
      await page.keyboard.type(" ");
      await expect(file(page).getByTestId("file-behind")).toBeVisible();
      await shot(page, "after");
    });
  });
}
