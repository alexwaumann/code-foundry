import { expect, test, type Page } from "@playwright/test";
import { openPluginPage, showFile, writeFile } from "./pluginPage";

/**
 * The bundled file viewer (plugins/bundled/file-viewer) as one document that is given one file
 * after another, which the app may do with any page of the role "file". How it reads a file is
 * in the plugin's own tests.
 */
const code = (n: number) => Array.from({ length: n }, (_, i) => `const line${String(i + 1)} = ${String(i + 1)}`).join("\n");
const row = (page: Page, line: number) => page.locator(`[data-content] [data-line="${String(line)}"]`);
const title = (page: Page) => page.locator("header strong");
const atEnd = (page: Page) => page.evaluate(() => innerHeight + scrollY >= document.documentElement.scrollHeight - 2);

test.beforeEach(async ({ page }) => {
  await openPluginPage(page, "plugins/bundled/file-viewer/ui/index.html", "github-dark");
  await writeFile(page, "/r/a.ts", code(900));
  await writeFile(page, "/r/b.ts", code(20).replaceAll("line", "other"));
  await writeFile(page, "/r/readme.md", `# Read me\n\n![Mark](docs/mark.svg)\n\n${"A paragraph.\n\n".repeat(200)}The end.`);
  await writeFile(page, "/r/docs/mark.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>');
  await writeFile(page, "/r/run.log", Array.from({ length: 300 }, (_, i) => `\u001b[32mstep\u001b[0m ${String(i)}`).join("\n") + "\n");
});

test("one page shows file after file, each at its line or where it was left", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.evaluate(() => { document.body.dataset.same = "yes"; });
  await showFile(page, { path: "/r/a.ts", line: 600 });
  await expect(row(page, 600)).toBeInViewport();
  await showFile(page, { path: "/r/b.ts" });
  await expect(title(page)).toHaveText("b.ts");
  await expect(row(page, 1)).toContainText("other1");
  await showFile(page, { path: "/r/readme.md" });
  await expect(page.getByRole("heading", { name: "Read me" })).toBeInViewport();
  await expect(page.getByRole("img", { name: "Mark" })).toHaveJSProperty("naturalWidth", 40);
  await expect(page.locator("diffs-container")).toHaveCount(0);
  // Back without a line: where the reader was.
  await showFile(page, { path: "/r/a.ts" });
  await expect(row(page, 600)).toBeInViewport();
  expect(await page.evaluate(() => document.body.dataset.same)).toBe("yes");
  expect(errors).toEqual([]);
});

test("files that follow each other faster than they are read leave only the last", async ({ page }) => {
  for (const path of ["/r/a.ts", "/r/readme.md", "/r/run.log", "/r/b.ts"]) await showFile(page, { path });
  await expect(row(page, 1)).toContainText("other1");
  await expect(title(page)).toHaveText("b.ts");
  await expect(page.locator(".log, .document")).toHaveCount(0);
});

test("wrap and the source of a kind are for every file, the same line twice is followed twice", async ({ page }) => {
  await showFile(page, { path: "/r/readme.md" });
  await page.getByRole("radio", { name: "Source" }).click();
  await page.getByRole("button", { name: "Wrap lines" }).click();
  await writeFile(page, "/r/other.md", "# Other");
  await showFile(page, { path: "/r/other.md" });
  await expect(row(page, 1)).toContainText("# Other");
  await expect(page.getByRole("button", { name: "Wrap lines" })).toHaveAttribute("aria-pressed", "true");
  await showFile(page, { path: "/r/a.ts", line: 600 });
  await expect(row(page, 600)).toBeInViewport();
  await page.getByRole("region").evaluate((box) => { box.scrollTop = 0; });
  await expect(row(page, 1)).toBeInViewport();
  await showFile(page, { path: "/r/a.ts", line: 600 });
  await expect(row(page, 600)).toBeInViewport();
});

test("a log opens at its end and follows it until the reader scrolls up", async ({ page }) => {
  await showFile(page, { path: "/r/run.log" });
  await expect(page.locator(".log code").last()).toHaveText("step 299");
  expect(await atEnd(page)).toBe(true);
  const log = Array.from({ length: 320 }, (_, i) => `step ${String(i)}`).join("\n") + "\n";
  await writeFile(page, "/r/run.log", log);
  await expect(page.locator(".log code").last()).toHaveText("step 319");
  await expect.poll(() => atEnd(page)).toBe(true);
  await page.evaluate(() => { scrollTo(0, 500); });
  await expect(page.locator(".log code").first()).not.toHaveText("step 0");
  await writeFile(page, "/r/run.log", `${log}step 320\n`);
  await expect(page.locator("header")).toContainText("321 lines");
  expect(await page.evaluate(() => scrollY)).toBe(500);
});

test("a file that goes away says so, and comes back where the reader was", async ({ page }) => {
  await showFile(page, { path: "/r/a.ts", line: 600 });
  await expect(row(page, 600)).toBeInViewport();
  await writeFile(page, "/r/a.ts", null);
  await expect(page.getByText("File not found")).toBeVisible();
  await writeFile(page, "/r/a.ts", code(900));
  await expect(row(page, 600)).toBeInViewport();
});
