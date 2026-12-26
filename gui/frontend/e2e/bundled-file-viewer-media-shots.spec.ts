import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { CF, invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * SHOTS=<dir>: video and audio in the app's own File tab and in the bundled file viewer's player,
 * side by side, in both schemes. What they do is in bundled-file-viewer-media.spec.ts.
 */
const FILES: Record<string, { original: string; plugin: string }> = {
  "clip.mp4": { original: "[data-testid=media-controls]", plugin: ".controls" },
  "tone.m4a": { original: "[data-testid=media-controls]", plugin: ".controls" },
  "broken.webm": { original: "[data-testid=file-media-unplayable]", plugin: "[role=status]" },
};
const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]:not([style*="width: 0px"])');

function bundled(name: string): Record<string, string> {
  const root = fileURLToPath(new URL(`../../../plugins/bundled/${name}/`, import.meta.url));
  const files = ["plugin.json", ...readdirSync(`${root}ui`, { recursive: true }).map((file) => `ui/${String(file)}`)].filter((file) => /\.(?:json|js|html|css)$/.test(file) && !file.includes("vendor"));
  return Object.fromEntries(files.map((file) => [file, readFileSync(root + file, "utf8")]));
}

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`media shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.skip(!process.env.SHOTS, "SHOTS=<dir>");
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });

    test("the original", async ({ page }) => {
      await mockPost("thread?state=idle"); // s-r1, in the project
      await openApp(page);
      await row(page, "s:s-r1").click();
      for (const [name, { original }] of Object.entries(FILES)) {
        expect(await invokeAs("s-r1", "file.open", { path: `${CF}/docs/media/${name}` })).toMatchObject({ ok: true });
        const tab = page.getByTestId("file-tab");
        await expect(tab).toHaveAttribute("data-path", `${CF}/docs/media/${name}`);
        await expect(tab.locator(original).first()).toBeVisible();
        // Its length is known once the metadata is in.
        if (!name.endsWith(".webm")) await expect(tab.getByTestId("media-duration")).not.toHaveText("--:--");
        await shot(page, `original-${name}`);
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
      for (const [name, { plugin }] of Object.entries(FILES)) {
        expect(await invokeAs("s-r1", "file.open", { path: `${CF}/docs/media/${name}` })).toMatchObject({ ok: true });
        await expect(viewer(page).locator("header strong")).toHaveText(name);
        await expect(viewer(page).locator(plugin).first()).toBeVisible();
        if (!name.endsWith(".webm")) await expect(viewer(page).locator(".clock").last()).not.toHaveText("--:--");
        await shot(page, `plugin-${name}`);
      }
    });
  });
}
