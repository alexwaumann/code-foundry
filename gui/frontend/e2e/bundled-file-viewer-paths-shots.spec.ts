import { expect, test, type Page } from "@playwright/test";
import { bundledPlugin, devPlugin } from "./devPlugin";
import { CF, invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * SHOTS=<dir>: a Markdown file's paths in code, in the app's own File tab and in the bundled
 * file viewer, side by side, in both schemes. What they do is in bundled-file-viewer-paths.spec.ts.
 */
const DOC = `${CF}/docs/notes/paths.md`;
const TEXT = [
  "# Where things are",
  "",
  "The composer is `src/components/Composer.tsx`, and a row of the list `src/components/ThreadRow.tsx:12`.",
  "Start from `src/index.ts` or the `README.md` beside this note: `x.md`.",
  "",
  "`npm run build` is no path, and `src/gone.ts` is not there.",
  "",
].join("\n");
const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]:not([style*="width: 0px"])');

test.beforeEach(async () => {
  await resetMock();
  await mockPost(`fs/write?path=${encodeURIComponent(DOC)}`, TEXT);
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`path chip shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.skip(!process.env.SHOTS, "SHOTS=<dir>");
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });

    test("the original", async ({ page }) => {
      await mockPost("thread?state=idle"); // s-r1, in the project
      await openApp(page);
      await row(page, "s:s-r1").click();
      expect(await invokeAs("s-r1", "file.open", { path: DOC })).toMatchObject({ ok: true });
      await expect(page.getByTestId("file-tab").getByTestId("path-chip")).toHaveCount(5);
      await shot(page, "original-paths");
    });

    test("the bundled file viewer", async ({ page }) => {
      const files = bundledPlugin("file-viewer");
      await mockPost("thread?state=idle");
      await devPlugin("/Users/dev/src/file-viewer", files);
      await mockPost("settings/external?plugins.file_view=plugin.file-viewer.file");
      await nativePages(page);
      await openApp(page);
      await row(page, "s:s-r1").click();
      expect(await invokeAs("s-r1", "file.open", { path: DOC })).toMatchObject({ ok: true });
      await expect(viewer(page).locator("[role=button][data-path]")).toHaveCount(5);
      await shot(page, "plugin-paths");
    });
  });
}
