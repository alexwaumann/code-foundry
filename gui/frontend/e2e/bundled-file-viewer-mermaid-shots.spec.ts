import { expect, test, type Page } from "@playwright/test";
import { CF, invokeAs, mockPost, openApp, resetMock, row, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * SHOTS=<dir>: Mermaid in the bundled file viewer, in both schemes: a file, one that does not
 * parse, and Markdown with a fence of each. What they do is in bundled-file-viewer-mermaid.spec.ts.
 */
const FILES = ["docs/architecture.mmd", "docs/broken.mmd", "docs/diagrams.md"];
const viewer = (page: Page) => page.frameLocator(SHOWN_PAGE);


test.beforeEach(async () => { await resetMock(); });

for (const scheme of ["dark", "light"] as const) {
  test.describe(`mermaid shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.skip(!process.env.SHOTS, "SHOTS=<dir>");
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });

    test("the bundled file viewer", async ({ page }) => {
      await mockPost("thread?state=idle");
      await nativePages(page);
      await openApp(page);
      await row(page, "s:s-r1").click();
      for (const file of FILES) {
        expect(await invokeAs("s-r1", "file.open", { path: `${CF}/${file}` })).toMatchObject({ ok: true });
        await expect(viewer(page).locator("header strong")).toHaveText(file.split("/")[1] ?? "");
        await expect(viewer(page).locator(".cf-mermaid svg, [role=alert]").first()).toBeVisible();
        await shot(page, `plugin-${file.split("/")[1] ?? ""}`);
      }
    });
  });
}
