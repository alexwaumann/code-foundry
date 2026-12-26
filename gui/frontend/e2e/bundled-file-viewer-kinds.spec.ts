import { expect, test, type Page } from "@playwright/test";
import { openPluginPage, showFile, writeFile } from "./pluginPage";

/**
 * The kinds of the bundled file viewer (plugins/bundled/file-viewer/src/kinds) that the page draws
 * itself: tables, records, patches, logs and terminal output. How each reads a text is in the
 * plugin's own tests (plugins/bundled/file-viewer/test).
 */
const details = (page: Page) => page.locator("header .details");
const cells = (page: Page, column: number) => page.locator(".grid-table > :not(.grid-head) .grid-row").evaluateAll(
  (rows, column) => rows.map((row) => row.children[column]?.textContent ?? ""), column);

test.beforeEach(async ({ page }) => {
  await openPluginPage(page, "plugins/bundled/file-viewer/ui/index.html", "github-dark");
});

/** What Copy contents copies, as the page's clipboard keeps it. */
const copied = async (page: Page) => {
  type Host = { pluginHost: { copied: string | null } };
  await page.evaluate(() => { (window as unknown as Host).pluginHost.copied = null; });
  await page.getByRole("button", { name: "Copy contents" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  return page.evaluate(() => (window as unknown as Host).pluginHost.copied);
};

test("a table sorts by a column up, down and back, and copies as tab-separated text in the order shown", async ({ page }) => {
  await writeFile(page, "/r/fruit.csv", "name,qty\npear,10\nfig,9\nkiwi,\nplum,\"1,200\"\n");
  await showFile(page, { path: "/r/fruit.csv" });
  await expect(details(page)).toHaveText(/^4 rows · 2 columns · /);
  const qty = page.getByRole("columnheader", { name: "qty" });
  await expect(cells(page, 2)).resolves.toEqual(["10", "9", "∅", "1,200"]);
  await qty.click();
  await expect(qty).toHaveAttribute("aria-sort", "ascending");
  await expect.poll(() => cells(page, 2)).toEqual(["9", "10", "1,200", "∅"]);
  expect(await copied(page)).toBe("name\tqty\nfig\t9\npear\t10\nplum\t1,200\nkiwi\t\n");
  await qty.click();
  await expect.poll(() => cells(page, 1)).toEqual(["plum", "pear", "fig", "kiwi"]);
  await qty.click();
  await expect(qty).toHaveAttribute("aria-sort", "none");
  await expect.poll(() => cells(page, 1)).toEqual(["pear", "fig", "kiwi", "plum"]);
  // Numbers stand at the right of their column.
  expect(await page.locator(".grid-table > :not(.grid-head) .grid-row").first().locator("span").nth(2).evaluate((cell) => getComputedStyle(cell).textAlign)).toBe("right");
  // The source copies the file as it is.
  await page.getByRole("radio", { name: "Source" }).click();
  expect(await copied(page)).toBe("name,qty\npear,10\nfig,9\nkiwi,\nplum,\"1,200\"\n");
});

test("JSON Lines: a row for each record, one that opens into its tree, and a line that is no JSON", async ({ page }) => {
  await writeFile(page, "/r/events.jsonl", '{"id":2,"user":{"name":"ann"}}\n\n{"id":1,"ok":true}\nnot json\n');
  await showFile(page, { path: "/r/events.jsonl" });
  await expect(details(page)).toHaveText(/^3 records · 1 invalid line · 3 fields · /);
  await expect(page.getByRole("columnheader")).toHaveText(["id", "user", "ok"]);
  await expect(cells(page, 0)).resolves.toEqual(["1", "3", "4"]);
  await expect(page.locator(".grid-row[data-flagged]")).toContainText("not json");
  const first = page.locator(".grid-record > [role=button]").first();
  await first.click();
  await expect(first).toHaveAttribute("aria-expanded", "true");
  const tree = page.locator(".grid-opened .json");
  // A record opens as deep as the app's does, and a click closes what is open.
  await expect(tree).toContainText('name : "ann"');
  await tree.getByRole("button", { name: "user {1}" }).click();
  await expect(tree).not.toContainText("ann");
  await page.getByRole("columnheader", { name: "id" }).click();
  await expect.poll(() => cells(page, 0)).toEqual(["3", "1", "4"]);
  expect(await copied(page)).toBe('id\tuser\tok\n1\t\ttrue\n2\t"{""name"":""ann""}"\t\nnot json\n');
});

const patch = [
  "diff --git a/a.ts b/a.ts", "--- a/a.ts", "+++ b/a.ts", "@@ -1,2 +1,2 @@", "-const a = 1;", "+const a = 2;", " const b = 1;",
  "diff --git a/b.ts b/b.ts", "new file mode 100644", "--- /dev/null", "+++ b/b.ts", "@@ -0,0 +1,2 @@", "+const c = 1;", "+const d = 1;", "",
].join("\n");

test("a patch is drawn as the app draws a diff, in one column or side by side for every patch", async ({ page }) => {
  await writeFile(page, "/r/change.patch", patch);
  await showFile(page, { path: "/r/change.patch" });
  await expect(details(page)).toHaveText(/^2 files · \+3 −1 · /);
  await expect(page.getByText("const a = 2;")).toBeVisible();
  await expect(page.getByText("const d = 1;")).toBeVisible();
  await expect(page.locator("[data-diff-type='split']")).toHaveCount(0);
  await page.getByRole("radio", { name: "Split" }).click();
  await expect(page.locator("[data-diff-type='split']")).not.toHaveCount(0);
  await writeFile(page, "/r/other.diff", patch);
  await showFile(page, { path: "/r/other.diff" });
  await expect(page.getByRole("radio", { name: "Split" })).toBeChecked();
  await page.getByRole("radio", { name: "Source" }).click();
  await expect(page.getByRole("radiogroup", { name: "Columns" })).toHaveCount(0);
});

test("a log's lines have their time and level in columns, and a level's lines can be shown alone", async ({ page }) => {
  await writeFile(page, "/r/app.log", [
    "2026-01-02T10:00:00.123Z INFO started port=8080",
    "2026-01-02T10:00:01Z [warn] slow request path=/a",
    "  at handler (a.ts:3)",
    '{"time":"2026-01-02T10:00:02Z","level":"error","msg":"failed","code":7}',
    "",
  ].join("\n"));
  await showFile(page, { path: "/r/app.log" });
  const rows = page.locator(".log .log-row");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0).locator(".log-time")).toHaveText("10:00:00.123");
  await expect(rows.nth(0).locator(".log-level")).toHaveText("INFO");
  await expect(rows.nth(0).locator(".log-key")).toHaveText("port=");
  await expect(rows.nth(3).locator("code")).toHaveText("failed code=7");
  // The line under a warning goes with it.
  await expect(rows.nth(2)).toHaveAttribute("data-level", "warn");
  const levels = page.getByRole("radiogroup", { name: "Show level" });
  await expect(levels.getByRole("radio")).toHaveText(["All 4", "Info 1", "Warn 2", "Error 1"]);
  await levels.getByRole("radio", { name: "Warn 2" }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText("at handler");
  expect(await copied(page)).toContain("2026-01-02T10:00:00.123Z INFO started port=8080\n");
});

test("terminal output in a text file is found by its colours, and a text without them stays code", async ({ page }) => {
  await writeFile(page, "/r/build.txt", "\u001b[31mfailed\u001b[0m in 2s\nnext\n");
  await writeFile(page, "/r/notes.txt", "plain\n");
  await showFile(page, { path: "/r/build.txt" });
  await expect(page.getByRole("radio", { name: "Rendered" })).toBeChecked();
  await expect(page.locator(".log code").first().locator("span")).toHaveText("failed");
  expect(await copied(page)).toBe("failed in 2s\nnext\n");
  await expect(details(page)).toHaveText(/^2 lines · /);
  await showFile(page, { path: "/r/notes.txt" });
  await expect(page.locator(".log")).toHaveCount(0);
  await expect(page.getByRole("radio")).toHaveCount(0);
});

test("a file with a line too long to wrap says why its lines are not wrapped", async ({ page }) => {
  await writeFile(page, "/r/min.js", `a\n${"x".repeat(50_001)}\n`);
  await showFile(page, { path: "/r/min.js" });
  const wrap = page.getByRole("button", { name: /^Wrap lines/ });
  await expect(wrap).toHaveAccessibleName("Wrap lines (off here: a line is over 50,000 characters)");
  await expect(wrap).toHaveAttribute("aria-disabled", "true");
  await writeFile(page, "/r/b.ts", "const b = 1;\n");
  await showFile(page, { path: "/r/b.ts" });
  await expect(page.getByRole("button", { name: "Wrap lines", exact: true })).toHaveAttribute("aria-pressed", "false");
});
