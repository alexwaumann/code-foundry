import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { CF, invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * SHOTS=<dir>: Mermaid in the app's own File tab and in the bundled file viewer, side by side,
 * in both schemes: a file, one that does not parse, and Markdown with a fence of each. What
 * they do is in bundled-file-viewer-mermaid.spec.ts and file-previews-mermaid.spec.ts.
 */
const FILES = ["docs/architecture.mmd", "docs/broken.mmd", "docs/diagrams.md"];
const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]:not([style*="width: 0px"])');

function bundled(name: string): Record<string, string> {
  const root = fileURLToPath(new URL(`../../../plugins/bundled/${name}/`, import.meta.url));
  const files = ["plugin.json", ...readdirSync(`${root}ui`, { recursive: true }).map((file) => `ui/${String(file)}`)].filter((file) => /\.(?:json|js|html|css)$/.test(file) && !file.includes("vendor"));
  return Object.fromEntries(files.map((file) => [file, readFileSync(root + file, "utf8")]));
}

test.beforeEach(async () => { await resetMock(); });

for (const scheme of ["dark", "light"] as const) {
  test.describe(`mermaid shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.skip(!process.env.SHOTS, "SHOTS=<dir>");
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });

    test("the original", async ({ page }) => {
      await mockPost("thread?state=idle"); // s-r1, in the project
      await openApp(page);
      await row(page, "s:s-r1").click();
      for (const file of FILES) {
        expect(await invokeAs("s-r1", "file.open", { path: `${CF}/${file}` })).toMatchObject({ ok: true });
        const tab = page.getByTestId("file-tab");
        await expect(tab).toHaveAttribute("data-path", `${CF}/${file}`);
        await expect(tab.locator(".cf-mermaid svg, [data-testid=file-mermaid-error]").first()).toBeVisible();
        await shot(page, `original-${file.split("/")[1] ?? ""}`);
      }
    });

    test("the bundled file viewer", async ({ page }) => {
      const files = bundled("file-viewer");
      await mockPost("thread?state=idle");
      await devPlugin("/Users/dev/src/file-viewer", files);
      await mockPost("settings/external?plugins.file_view=plugin.file-viewer.file");
      await nativePages(page, files);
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
