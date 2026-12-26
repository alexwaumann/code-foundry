import { expect, test, type Locator, type Page } from "@playwright/test";
import { holdStats, holdText, invoked, openPluginPage, releaseStats, showFile, threadOffScreen, writeFile } from "./pluginPage";

/**
 * The bundled file viewer (plugins/bundled/file-viewer) as one document that is given one file
 * after another, which the app may do with any page of the role "file". How a file is read is
 * in the page SDK's tests (src/pagelib/useFile.test.tsx).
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

test("a text is read beside its stat, not after it, and a read of another version than the stat's is read again", async ({ page }) => {
  const reads = () => page.evaluate(() => (window as unknown as { pluginHost: { sent: { type: string; command?: string; args?: { path: string } }[] } }).pluginHost.sent
    .filter((m) => m.type === "cf:view:read" && m.command === "file.read").map((m) => m.args?.path));
  await writeFile(page, "/r/shot.png", "not text");
  await holdStats(page);
  await showFile(page, { path: "/r/a.ts" });
  await expect.poll(reads).toEqual(["/r/a.ts"]);
  // The text read has the file as it was; the stat, once it answers, has a newer one.
  await writeFile(page, "/r/a.ts", code(900).replace("line1 ", "first "));
  await releaseStats(page);
  await expect(row(page, 1)).toContainText("first");
  // A picture is not read before its stat says what it is, nor after.
  await holdStats(page);
  await showFile(page, { path: "/r/shot.png" });
  await releaseStats(page);
  await expect(title(page)).toHaveText("shot.png");
  expect((await reads()).filter((path) => path === "/r/shot.png")).toEqual([]);
});

test("what Code Foundry holds of a file is asked for beside its read, and is drawn without the file's text first", async ({ page }) => {
  const reads = () => page.evaluate(() => (window as unknown as { pluginHost: { sent: { type: string; command?: string; args?: { path: string } }[] } }).pluginHost.sent
    .filter((m) => m.type === "cf:view:read" && (m.command === "file.read" || m.command === "file.unsaved")).map((m) => `${m.command ?? ""} ${m.args?.path ?? ""}`).sort());
  await holdText(page, "/r/b.ts", "typed1\ntyped2");
  // Whether the file's own text was ever in the page.
  await page.evaluate(() => {
    const seen = new MutationObserver(() => { if (document.body.textContent.includes("other1")) document.body.dataset.disk = "drawn"; });
    seen.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await holdStats(page);
  await showFile(page, { path: "/r/b.ts" });
  await expect.poll(reads).toEqual(["file.read /r/b.ts", "file.unsaved /r/b.ts"]);
  await releaseStats(page);
  await expect(page.locator('[data-content][contenteditable="true"] [data-line="1"]')).toContainText("typed1");
  expect(await page.evaluate(() => document.body.dataset.disk)).toBeUndefined();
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

/** Writes a file and looks at each frame until a line has its new text, and then until that line has colours. */
const change = (page: Page, path: string, text: string, line: number, says: string) => page.evaluate(([path, text, line, says]) => new Promise<object>((done) => {
  const at = (n: number) => document.querySelector("diffs-container")?.shadowRoot?.querySelector(`[data-content] [data-line="${String(n)}"]`);
  const colours = (n: number) => (at(n)?.querySelectorAll("span").length ?? 0) > 1;
  let first: object | undefined;
  const tops = new Set<number>();
  const marks = new Set<string | null | undefined>();
  const look = () => {
    if (at(line)?.textContent.includes(says)) {
      first ??= { changed: colours(line), beside: colours(line + 1) };
      tops.add(Math.round(at(line)?.getBoundingClientRect().top ?? -1));
      marks.add(at(line)?.parentElement?.querySelector("[data-selected-line]")?.getAttribute("data-line"));
      if (colours(line)) { done({ first, tops: tops.size, marks: [...marks] }); return; }
    }
    requestAnimationFrame(look);
  };
  (window as unknown as { pluginHost: { write: (path: string, text: string) => void } }).pluginHost.write(path, text);
  look();
}), [path, text, line, says] as const);

test("a changed text shows at once and gets its colours after, with the reader and the mark where they were", async ({ page }) => {
  const lines = code(6_000).split("\n");
  await writeFile(page, "/r/long.ts", lines.join("\n"));
  await showFile(page, { path: "/r/long.ts", line: 3_000 });
  await expect(row(page, 3_000)).toBeInViewport();
  // Still without any colours: the text is there before them.
  lines[2_999] = "const early = 1";
  expect(await change(page, "/r/long.ts", lines.join("\n"), 3_000, "early")).toMatchObject({ first: { changed: false }, tops: 1, marks: ["3000"] });
  await expect(page.locator("[data-cf-loading]")).toHaveCount(0);
  await expect(row(page, 3_001).locator("span").nth(1)).toBeAttached();
  lines[2_999] = "const late = 2";
  expect(await change(page, "/r/long.ts", lines.join("\n"), 3_000, "late")).toEqual({ first: { changed: false, beside: true }, tops: 1, marks: ["3000"] });
});

test("a log opens at its end and follows it until the reader scrolls up", async ({ page }) => {
  await showFile(page, { path: "/r/run.log" });
  await expect(page.locator(".log code").last()).toHaveText("step 299");
  await expect.poll(() => atEnd(page)).toBe(true);
  const log = Array.from({ length: 320 }, (_, i) => `step ${String(i)}`).join("\n") + "\n";
  await writeFile(page, "/r/run.log", log);
  await expect(page.locator(".log code").last()).toHaveText("step 319");
  await expect.poll(() => atEnd(page)).toBe(true);
  await page.evaluate(() => { scrollTo(0, 500); });
  await expect(page.locator(".log code", { hasText: /^step 25\s*$/ })).toBeInViewport();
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

test("a range is marked whole, and the user's editor opens where the reader is or at the selection", async ({ page }) => {
  await showFile(page, { path: "/r/a.ts", line: 600, endLine: 603 });
  await expect(row(page, 600)).toBeInViewport();
  await expect(page.locator("[data-content] [data-selected-line]")).toHaveCount(4);
  await page.getByRole("region").evaluate((box) => { box.scrollTop = 19 * 299; });
  // The place is kept once the scroll rests.
  const kept = () => page.evaluate(() => JSON.stringify((window as unknown as { pluginHost: { draft: unknown } }).pluginHost.draft));
  await expect.poll(kept).toContain('"line":299');
  await page.getByRole("button", { name: "Open in editor" }).click();
  await page.locator('[data-column-number="305"]').click();
  await page.getByRole("button", { name: "Open in editor" }).click();
  expect(await invoked(page)).toEqual([["file.open-in", { path: "/r/a.ts", line: 299 }], ["file.open-in", { path: "/r/a.ts", line: 305 }]]);
});

test("a comment on selected lines goes to the message with the place and the lines", async ({ page }) => {
  await showFile(page, { path: "/r/b.ts" });
  await page.locator('[data-column-number="3"]').click();
  await page.locator('[data-column-number="4"]').click({ modifiers: ["Shift"] });
  const comment = page.getByRole("textbox", { name: "Comment on lines 3–4" });
  await comment.fill("Why both?");
  await comment.press("Enter");
  await expect(page.getByRole("status")).toHaveText("Added to the message");
  await expect(comment).toHaveValue("");
  expect(await invoked(page)).toEqual([["composer.stage", { text: "Why both?", quote: { file: "/r/b.ts", lines: "3-4", text: "const other3 = 3\nconst other4 = 4" } }]]);
});

test("a comment for a thread that no window shows is kept for it: the words go, and the note says where they are", async ({ page }) => {
  await threadOffScreen(page);
  await showFile(page, { path: "/r/b.ts" });
  await page.locator('[data-column-number="3"]').click();
  const comment = page.getByRole("textbox", { name: "Comment on line 3" });
  await comment.fill("Why?");
  await comment.press("Enter");
  await expect(page.getByRole("status")).toHaveText("Added to the message; show the thread to see it");
  await expect(comment).toHaveValue("");
});

test("a document's links go to a heading, to a file's lines and to the browser", async ({ page }) => {
  await writeFile(page, "/r/docs/links.md", `[down](#the-end) [lines](../a.ts#L28-L35) [site](https://example.org/x) [mail](mailto:a@example.org)\n\n${"Text.\n\n".repeat(200)}## The end`);
  await showFile(page, { path: "/r/docs/links.md" });
  await expect(page.getByRole("link")).toHaveText(["down", "lines", "site"]);
  await page.getByRole("link", { name: "lines" }).click();
  await page.getByRole("link", { name: "site" }).click();
  await page.getByRole("link", { name: "down" }).click();
  await expect(page.getByRole("heading", { name: "The end" })).toBeInViewport();
  expect(await invoked(page)).toEqual([
    ["file.open", { path: "../a.ts", base: "/r/docs", line: 28, endLine: 35 }],
    ["url.open", { url: "https://example.org/x" }],
  ]);
});

test("a document with images above the reader comes back where it was left, each time", async ({ page }) => {
  const picture = (n: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="${String(300 + n)}"/>`;
  for (const n of [1, 2, 3]) await writeFile(page, `/r/docs/p${String(n)}.svg`, picture(n));
  await writeFile(page, "/r/guide.md", `# Guide\n\n![One](docs/p1.svg)\n\n![Two](docs/p2.svg)\n\n![Three](docs/p3.svg)\n\n${"A paragraph.\n\n".repeat(200)}`);
  const drawn = () => page.evaluate(() => [...document.images].filter((i) => i.naturalHeight > 300).length);
  await showFile(page, { path: "/r/guide.md" });
  await expect.poll(drawn).toBe(3);
  await page.evaluate(() => { scrollTo(0, 2000); });
  for (let i = 0; i < 3; i++) {
    for (const path of ["/r/a.ts", "/r/b.ts"]) {
      await showFile(page, { path });
      await expect(title(page)).toHaveText(path.slice(3));
      await expect(row(page, 1)).toBeVisible();
    }
    await showFile(page, { path: "/r/guide.md" });
    await expect.poll(drawn).toBe(3);
    await page.evaluate(() => new Promise<void>((done) => { let n = 0; const next = () => { if (++n > 5) done(); else requestAnimationFrame(next); }; next(); }));
    expect(await page.evaluate(() => scrollY)).toBe(2000);
  }
});

test("a log that was scrolled up comes back there, and one left at its end at its end", async ({ page }) => {
  await writeFile(page, "/r/long.log", Array.from({ length: 3000 }, (_, i) => `step ${String(i)}`).join("\n") + "\n");
  const away = async () => {
    await showFile(page, { path: "/r/b.ts" });
    await expect(row(page, 1)).toBeVisible();
    await showFile(page, { path: "/r/long.log" });
    await expect(page.locator(".log")).toBeVisible();
  };
  await showFile(page, { path: "/r/long.log" });
  await expect.poll(() => atEnd(page)).toBe(true);
  await away();
  await expect.poll(() => atEnd(page)).toBe(true);
  await page.evaluate(() => { scrollTo(0, 20_000); });
  await expect(page.locator(".log code", { hasText: /^step 1000\s*$/ })).toBeInViewport();
  await away();
  await expect(page.locator(".log code", { hasText: /^step 1000\s*$/ })).toBeInViewport();
  expect(await page.evaluate(() => scrollY)).toBe(20_000);
});

test("the names of a table's columns stand over their cells", async ({ page }) => {
  await writeFile(page, "/r/wide.csv", Array.from({ length: 3 }, (_, r) => Array.from({ length: 20 }, (_, c) => `value ${String(r)} ${String(c)}`).join(",")).join("\n"));
  await showFile(page, { path: "/r/wide.csv" });
  const lefts = (row: Locator) => row.locator(":scope > span").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().left));
  const names = page.locator(".grid-head .grid-row");
  await expect(names.locator(":scope > span")).toHaveCount(21);
  expect(await lefts(names)).toEqual(await lefts(page.locator(".grid-row").nth(1)));
});

test("a wide table's row numbers stay at the left, over the cells that go under them", async ({ page }) => {
  // Of 80 rows only those near the view are drawn, of 3 all are: two layouts of the list.
  for (const rows of [80, 3]) {
    await writeFile(page, "/r/wide.csv", Array.from({ length: rows }, (_, r) => Array.from({ length: 20 }, (_, c) => `value ${String(r)} ${String(c)}`).join(",")).join("\n"));
    await showFile(page, { path: "/r/wide.csv" });
    await expect(page.locator(".grid-row")).not.toHaveCount(0);
    await page.evaluate(() => { scrollTo(800, 0); });
    const numbers = await page.locator(".grid-row > .number").evaluateAll((cells) => cells.slice(0, 3).map((cell) => {
      const { left, right, top, bottom } = cell.getBoundingClientRect();
      const at = [left + 2, right - 2].map((x) => document.elementFromPoint(x, (top + bottom) / 2) === cell);
      return { text: cell.textContent, left, at, clear: /^rgba\(.*, 0(\.\d+)?\)$/.test(getComputedStyle(cell).backgroundColor) };
    }));
    expect(numbers).toEqual(["", "1", "2"].map((text) => ({ text, left: 0, at: [true, true], clear: false })));
  }
});

test("the header stays over what scrolls sideways, and a long name is cut before its buttons", async ({ page }) => {
  await page.setViewportSize({ width: 476, height: 700 });
  const header = () => page.locator("header").evaluate((el) => { const { left, right } = el.getBoundingClientRect(); return [left, right]; });
  await writeFile(page, "/r/wide.csv", Array.from({ length: 80 }, (_, r) => Array.from({ length: 20 }, (_, c) => `value ${String(r)} ${String(c)}`).join(",")).join("\n"));
  await writeFile(page, "/r/wide.log", `${"wide ".repeat(200)}\n`.repeat(80));
  for (const [path, body] of [["/r/wide.csv", ".grid-table"], ["/r/wide.log", ".log"]] as const) {
    await showFile(page, { path });
    await expect(page.locator(body)).toBeVisible();
    await page.evaluate(() => { scrollTo(800, 100); });
    expect(await page.evaluate(() => scrollX), path).toBe(800);
    expect(await header(), path).toEqual([0, 476]);
  }
  const name = "PullRequestReviewCommentsTimeline.test.tsx";
  await writeFile(page, `/r/src/${name}`, "x");
  for (const width of [476, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await showFile(page, { path: `/r/src/${name}` });
    await expect(title(page)).toHaveText(name);
    // With the text comes the Edit button, which leaves the name less room.
    await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
    const button = page.getByRole("button", { name: "Copy path" });
    const left = (await button.boundingBox())?.x ?? 0;
    expect(await title(page).evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(left);
  }
});
