import { expect, test, type Page } from "@playwright/test";
import { invoked, openPluginPage, showFile, writeFile } from "./pluginPage";

/**
 * Paths in a Markdown document's inline code (src/pagelib/markdownPaths): which are asked about,
 * and when, needs a browser that knows what is on screen. What a chip is and does is in
 * src/pagelib/markdownPaths.test.tsx.
 */
const asked = (page: Page) => page.evaluate(() => (window as unknown as { pluginHost: { sent: { type: string; command?: string; args?: { paths?: string[] } }[] } }).pluginHost.sent
  .filter((m) => m.type === "cf:view:read" && m.command === "file.viewable").map((m) => m.args?.paths ?? []));
const chip = (page: Page, path: string) => page.locator(`[role=button][data-path="${path}"]`);

test.beforeEach(async ({ page }) => {
  await openPluginPage(page, "plugins/bundled/file-viewer/ui/index.html", "github-dark");
  await writeFile(page, "/r/src/a.ts", "export const a = 1;\n");
  await writeFile(page, "/r/src/b.ts", "export const b = 2;\n");
  await writeFile(page, "/r/docs/notes.md", "# Notes\n");
  await writeFile(page, "/r/docs/guide.md", `# Guide\n\nStart in \`src/a.ts:1\`, beside it \`notes.md\`, not \`gone.ts\`.\n\n${"A paragraph.\n\n".repeat(200)}At the end, \`src/b.ts\`.\n`);
});

test("asks about the paths on screen in one call, and about the others when they come", async ({ page }) => {
  await showFile(page, { path: "/r/docs/guide.md", worktreePath: "/r" });
  await expect(chip(page, "src/a.ts")).toBeVisible();
  await expect(chip(page, "notes.md")).toBeVisible();
  await expect(page.locator("code", { hasText: "gone.ts" })).toBeVisible();
  expect(await asked(page)).toEqual([["/r/docs/src/a.ts", "/r/src/a.ts", "/r/docs/notes.md", "/r/notes.md", "/r/docs/gone.ts", "/r/gone.ts"]]);

  await page.locator("code", { hasText: "src/b.ts" }).scrollIntoViewIfNeeded();
  await expect(chip(page, "src/b.ts")).toBeInViewport();
  expect((await asked(page)).slice(1)).toEqual([["/r/docs/src/b.ts", "/r/src/b.ts"]]);

  await chip(page, "src/b.ts").click();
  await page.evaluate(() => { scrollTo(0, 0); });
  await chip(page, "src/a.ts").press("Enter");
  expect((await invoked(page)).filter(([c]) => c === "file.open")).toEqual([["file.open", { path: "/r/src/b.ts" }], ["file.open", { path: "/r/src/a.ts", line: 1 }]]);
});
