import { expect, test } from "@playwright/test";
import { invokeAs, openApp, resetMock, row, threadPrompt } from "./fixtures";
import { openPluginPage, showFile, threadOffScreen, writeFile } from "./pluginPage";

/**
 * composer.stage: screenshots only. What comes in, and when, is tested in
 * src/stores/composerStaged.test.ts and page-verbs.spec.ts; the viewer's note in
 * bundled-file-viewer.spec.ts. SHOTS=<dir> saves a thread's composer once a quote and a file
 * staged while no window showed it came in, and the file viewer's note after a comment for such
 * a thread, in both schemes (WebKit, 1280x800 at 2x).
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`composer.stage shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("a thread's composer with what was held for it", async ({ page }) => {
      await openApp(page);
      await invokeAs("", "composer.stage", { thread: "s-6", "quote-file": "zshrc", "quote-lines": "12-13", "quote-text": "export PATH=\"$HOME/bin:$PATH\"\nexport PATH=\"$HOME/.local/bin:$PATH\"", text: "Can these two lines be one?", attachments: "/Users/dev/src/code-foundry/docs/shots/large.png" });
      await row(page, "s:s-6").click();
      const prompt = threadPrompt(page);
      await expect(prompt.getByText("Can these two lines be one?")).toBeVisible();
      await expect(page.getByTestId("thread-composer").locator("img").first()).toBeVisible();
      const box = await page.getByTestId("thread-composer").boundingBox();
      if (!box) throw new Error("no composer");
      await page.screenshot({ path: `${String(process.env.SHOTS)}/composer-held-${scheme}.png`, clip: { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 32 } });
    });

    test("the file viewer's note after a comment for a thread no window shows", async ({ page }) => {
      await openPluginPage(page, "plugins/bundled/file-viewer/ui/index.html", scheme === "dark" ? "github-dark" : "github-light");
      await writeFile(page, "/r/b.ts", Array.from({ length: 20 }, (_, i) => `const other${String(i + 1)} = ${String(i + 1)}`).join("\n"));
      await threadOffScreen(page);
      await showFile(page, { path: "/r/b.ts" });
      await page.locator('[data-column-number="3"]').click();
      const comment = page.getByRole("textbox", { name: "Comment on line 3" });
      await comment.fill("Why 3?");
      await comment.press("Enter");
      await expect(page.getByRole("status")).toBeVisible();
      const form = await page.locator("form.comment").boundingBox();
      if (!form) throw new Error("no comment form");
      await page.screenshot({ path: `${String(process.env.SHOTS)}/viewer-note-${scheme}.png`, clip: { x: 0, y: Math.max(0, form.y - 12), width: 1280, height: form.height + 24 } });
    });
  });
}
