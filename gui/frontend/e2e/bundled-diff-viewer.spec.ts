import { expect, test, type Page } from "@playwright/test";
import { changedFile, numbered, ready, textOf } from "./diffPage";
import { holdInvokes, invoked, openPluginPage, releaseInvoke, serve, setPluginTheme, type Served } from "./pluginPage";

/**
 * The bundled diff viewer (plugins/bundled/diff-viewer) in a browser: where the list is at each
 * width, how much of a long one is drawn, one document from file to file, the lines that go to
 * the message, the line that a tab is opened at, the list through a change, and a pull request's
 * file with more of it around a change and its review. What it makes of sides,
 * paths and lines is in its own tests, and how the files are read in the page SDK's.
 */
const code = numbered(300);
const files = [changedFile("docs/guide.md", ["One", "Two"], [2]), changedFile("src/a.ts", code, [40]), changedFile("src/b.ts", numbered(60, (i) => `const b${String(i)} = ${String(i)};`), [2, 3])];
const sha = "a".repeat(40);

/** What the app answers of a checkout where these files differ, the third time they were written for a `revision` of 3. */
function answers(changed: readonly { path: string; base: string; head: string }[], revision = 2): Served["answers"] {
  const version = (text: string, revision: number) => ({ exists: true, etag: String(revision), size: text.length, binary: false, submodule: false, truncated: false, text });
  return {
    "worktree.list": { items: [{ head: sha, status: { base: { name: "origin/main" } } }] },
    "git.log": { base: { kind: "merge-base" }, head: { kind: "working-tree" }, items: [], more: false, total: 0 },
    "diff.get": {
      base: { kind: "merge-base", ref: "origin/main", commit: sha }, head: { kind: "working-tree" },
      items: changed.map(({ path }) => ({ path, status: "modified", added: 1, deleted: 1, binary: false, submodule: false, baseEtag: "1", headEtag: String(revision) })), more: false,
      totals: { files: changed.length, added: changed.length, deleted: changed.length }, skippedNames: 0, refusedFiles: 0, unmatchedPaths: [], etag: String(revision),
    },
    ...Object.fromEntries(changed.flatMap(({ path, base, head }) => [[`diff.file ${path} 1`, version(base, 1)], [`diff.file ${path} ${String(revision)}`, version(head, revision)]])),
  };
}

const checkout = { projectId: "p", worktreePath: "/r", threadId: "s-1" };
const sides = { base: { kind: "merge-base" }, head: { kind: "working-tree" }, seq: 0 };
const option = (page: Page, name: string) => page.getByRole("option").filter({ hasText: name });
const list = (page: Page) => page.getByRole("listbox", { name: "Changed files" });
const title = (page: Page) => page.locator(".shown header .name");
/** A row of the new side of the one file that is shown, by its number. */
const line = (page: Page, number: number) => page.locator(`[data-content] [data-line="${String(number)}"]:not([data-line-type="change-deletion"])`);
/** What the page sent the app of one type. */
const sentOf = (page: Page, type: string) => page.evaluate((of) => (window as unknown as { pluginHost: { sent: { type: string }[] } }).pluginHost.sent.filter((one) => one.type === of), type);
const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is not on the page`);
  return found;
};

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 640 });
  await openPluginPage(page, "plugins/bundled/diff-viewer/ui/index.html", "github-dark");
});

test("the files are beside the code when it is wide, above it when it is narrow, and one document shows each", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await serve(page, { model: checkout, location: sides, answers: answers(files) });
  await page.evaluate(() => { document.body.dataset.same = "yes"; });
  await expect(title(page)).toHaveText("guide.md");
  await option(page, "a.ts").click();
  await expect(title(page)).toHaveText("a.ts");
  await expect(line(page, 40)).toContainText("now another");
  await expect(line(page, 40)).toBeInViewport();
  let [files_, code_] = [await box(page, ".files"), await box(page, ".diff")];
  expect(files_.x + files_.width).toBeLessThanOrEqual(code_.x);

  await page.setViewportSize({ width: 450, height: 640 });
  await expect.poll(async () => (await box(page, ".diff")).x).toBeLessThan(20);
  [files_, code_] = [await box(page, ".files"), await box(page, ".diff")];
  expect(files_.y + files_.height).toBeLessThanOrEqual(code_.y);
  // Enough of the code is left to read it.
  expect(code_.height).toBeGreaterThan(180);
  await page.getByRole("button", { name: "Next file" }).click();
  await expect(title(page)).toHaveText("b.ts");
  await expect(line(page, 2)).toContainText("now another");
  expect(await page.evaluate(() => [document.body.dataset.same, document.documentElement.scrollWidth <= innerWidth])).toEqual(["yes", true]);
  expect(errors).toEqual([]);
});

test("of thousands of files only those in view are drawn, and the keys reach the last", async ({ page }) => {
  const many = Array.from({ length: 2000 }, (_, i) => changedFile(`src/file${String(i).padStart(4, "0")}.ts`, ["one"], [1]));
  for (const width of [1000, 450]) {
    await page.setViewportSize({ width, height: 640 });
    await serve(page, { model: checkout, location: sides, answers: answers(many) });
    await expect(option(page, "file0000.ts")).toBeVisible();
    expect(await page.getByRole("option").count()).toBeLessThan(60);
    await list(page).focus();
    await page.keyboard.press("End");
    await expect(option(page, "file1999.ts")).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(title(page)).toHaveText("file1999.ts");
    expect(await page.getByRole("option").count()).toBeLessThan(60);
    // A list of another height, which still shows the file that is open.
    await page.setViewportSize({ width: width === 1000 ? 450 : 1000, height: 640 });
    await expect(option(page, "file1999.ts")).toBeInViewport();
  }
});

test("a file that is written while it is read keeps the reader's place", async ({ page }) => {
  await serve(page, { model: checkout, location: { ...sides, path: "src/a.ts" }, answers: answers([changedFile("src/a.ts", code, [10, 60, 120, 180, 240])]) });
  await expect(line(page, 10)).toBeVisible();
  await page.locator(".diff").hover();
  await page.mouse.wheel(0, 250);
  await expect(line(page, 120)).toBeInViewport();
  // One that did not change, above the one that will. Lines that come into view are drawn again
  // with their colours, each where it was: it is read once they are in.
  await expect(line(page, 118).locator("span[style*=color]").first()).toBeAttached();
  const top = (await line(page, 118).boundingBox())?.y;
  await serve(page, { answers: answers([changedFile("src/a.ts", code, [10, 60, 120, 121, 180, 240])], 3) });
  await expect(line(page, 121)).toContainText("now another");
  // The new line's colours come after its text, and the rows are drawn again for them, each where
  // it was: one read in between is of a row that is going.
  await expect(line(page, 121).locator("span[style*=color]").first()).toBeAttached();
  expect((await line(page, 118).boundingBox())?.y).toBe(top);
});

test("lines that are selected go to the message with their file, their numbers and what is compared", async ({ page }) => {
  await serve(page, { model: checkout, location: { ...sides, path: "src/b.ts" }, answers: answers(files) });
  await ready(page);
  const number = (n: number) => page.locator("diffs-container").locator(`[data-column-number="${String(n)}"]`).last();
  await number(3).dragTo(number(4));
  await expect(page.locator(".quote")).toContainText("Lines 3–4 of b.ts");
  await page.getByRole("button", { name: "Add to message" }).click();
  await expect(page.getByRole("status")).toHaveText("Added to the message");
  expect(await invoked(page)).toEqual([["composer.stage", { quote: { file: "src/b.ts:3-4, in the diff of Working tree against origin/main", text: "+const b3 = 3; // now another\n const b4 = 4;" } }]]);
});

test("what went wrong with an action is said in the app's toast, and nothing stays over the diff", async ({ page }) => {
  await serve(page, { model: checkout, location: sides, answers: { ...answers(files), "file.open": "there is nothing at /r/docs/guide.md" } });
  await ready(page);
  await page.getByRole("button", { name: "Open file" }).click();
  await expect.poll(async () => (await invoked(page)).filter(([command]) => command === "notification.post"))
    .toEqual([["notification.post", { title: "there is nothing at /r/docs/guide.md", level: "error", toast: true }]]);
  await expect(page.locator(".notice")).toHaveCount(0);
});

test("at a commit that the app's viewer went to, All changes goes back to what that one showed", async ({ page }) => {
  const at = (commit: string, parent: string) => ({ sha: commit, shortSha: commit.slice(0, 7), parents: [parent], shallow: false, subject: `Commit ${commit.slice(0, 1)}`, author: { name: "o" } });
  const [b, c] = ["b".repeat(40), "c".repeat(40)];
  const ref = (name: string) => ({ kind: "ref", ref: name });
  const all = { ...answers(files), "git.log": { base: sides.base, head: sides.head, items: [at(c, b), at(b, sha)], more: false, total: 2 } };
  const back = { base: sides.base, head: sides.head, path: "src/b.ts" };
  await serve(page, { model: checkout, location: { ...sides, base: ref(sha), head: ref(b), commit: { sha: b, back } }, answers: all });
  await expect(title(page)).toHaveText("guide.md");
  const band = page.getByRole("region", { name: "Commit", exact: true });
  await expect(band).toContainText("Commit b");
  // On to another commit, which keeps the way back.
  await page.getByRole("button", { name: /^Commits/ }).click();
  await option(page, "Commit c").click();
  await expect(band).toContainText("Commit c");
  await page.getByRole("button", { name: "All changes" }).click();
  await expect(title(page)).toHaveText("b.ts");
  await expect(band).toHaveCount(0);
  await expect(page.getByRole("button", { name: "All changes" })).toHaveCount(0);
});

test("a pull request opens at a file, shows more of it around a change, and lists its files in a menu when it is narrow", async ({ page }) => {
  const patch = [
    "diff --git a/docs/guide.md b/docs/guide.md", "--- a/docs/guide.md", "+++ b/docs/guide.md", "@@ -1,2 +1,2 @@", " One", "-Two", "+Three",
    "diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -39,3 +39,3 @@", ` ${code[38] ?? ""}`, `-${code[39] ?? ""}`, "+changed();", ` ${code[40] ?? ""}`,
    "diff --git a/src/b.ts b/src/b.ts", "--- a/src/b.ts", "+++ b/src/b.ts", "@@ -1 +1 @@", "-one", "+two", "",
  ].join("\n");
  await page.setViewportSize({ width: 450, height: 640 });
  await serve(page, {
    model: { repo: "o/r", number: 7, threadId: "s-1" }, location: { path: "src/a.ts", seq: 1, line: 40 },
    answers: {
      // Pushed to since: the diff is still of the commit that the detail has.
      "pr.get": {
        commit: { sha, baseSha: "b".repeat(40), current: false },
        pullRequest: { number: 7, title: "Seven", head: { sha: "c".repeat(40), branch: "seven" }, base: { branch: "main" }, state: "open", author: { login: "o" }, url: "https://github.com/o/r/pull/7" },
        reviewers: { items: [], more: false }, viewer: { canUpdate: false, canClose: false, canReopen: false },
      },
      "diff.get": {
        base: { kind: "ref", commit: "b".repeat(40) }, head: { kind: "ref", ref: sha, commit: sha }, items: [], more: false,
        totals: { files: 0, added: 0, deleted: 0 }, skippedNames: 0, refusedFiles: 0, unmatchedPaths: [], etag: "1",
        patch: { text: patch, size: patch.length, offset: 0, truncated: false, mime: "text/x-diff" },
      },
      "diff.file": { exists: true, text: textOf(code.map((text, i) => (i === 39 ? "changed();" : text))), truncated: false, binary: false },
    },
  });
  await expect(title(page)).toHaveText("a.ts");
  await expect(line(page, 40)).toHaveText("changed();");
  await expect(line(page, 40)).toHaveAttribute("data-selected-line", /./);
  await ready(page);
  await expect(line(page, 38)).toHaveCount(0);
  // Beside its icon, whose inside Playwright takes for something in front.
  await page.locator("diffs-container").locator("[data-expand-button]").first().click({ position: { x: 3, y: 3 } });
  await expect(line(page, 38)).toHaveText(code[37] ?? "");
  const number = page.locator("diffs-container").locator('[data-column-number="40"]').last();
  // The line that the tab was opened at, which a click makes the reader's.
  await number.click();
  await page.getByRole("button", { name: "Add to message" }).click();
  await expect(page.getByRole("status")).toHaveText("Added to the message");
  expect(await invoked(page)).toEqual([["composer.stage", { quote: { file: "src/a.ts:40, in the diff of o/r#7", text: "+changed();" } }]]);

  await expect(list(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Files: 3" }).click();
  await expect(list(page)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText("guide.md");
  await expect(list(page)).toHaveCount(0);
  await page.setViewportSize({ width: 1000, height: 640 });
  await expect(list(page)).toBeVisible();
  // The app names the tab, "Diff #7", whatever file is shown.
  expect(await sentOf(page, "cf:view:title")).toEqual([]);
});

test("a tab opened at lines marks them, also where the diff folds them away, and goes to them again each time it is opened there", async ({ page }) => {
  const at = { ...sides, path: "src/a.ts", line: 200, endLine: 201, seq: 1 };
  await serve(page, { model: checkout, location: at, answers: answers([changedFile("src/a.ts", code, [10, 40, 70, 100, 140, 170, 200, 230, 260, 290])]) });
  await expect(line(page, 200)).toBeInViewport();
  // A third down, as the app has it, also in a page that opens there and so has no box yet.
  const down = async () => {
    const [row, diff] = [await line(page, 200).boundingBox(), await page.locator(".diff").boundingBox()];
    return row && diff ? Math.round(((row.y - diff.y) / diff.height) * 100) : null;
  };
  await expect.poll(down).toBeGreaterThan(30);
  expect(await down()).toBeLessThan(37);
  await expect(line(page, 200)).toHaveAttribute("data-selected-line", /./);
  await expect(line(page, 201)).toHaveAttribute("data-selected-line", /./);
  await page.locator(".diff").hover();
  await page.mouse.wheel(0, -10_000);
  await expect(line(page, 10)).toBeInViewport();
  await expect(line(page, 200)).not.toBeInViewport();
  // Opened there again: another seq.
  await serve(page, { location: { ...at, seq: 2 } });
  await expect(line(page, 200)).toBeInViewport();
  // One that the diff leaves out among the lines that did not change.
  await serve(page, { location: { ...at, line: 120, endLine: undefined, seq: 3 } });
  await expect(line(page, 120)).toBeInViewport();
  await expect(line(page, 120)).toHaveAttribute("data-selected-line", /./);
});

test("the filter of the list is kept with the tab", async ({ page }) => {
  const many = Array.from({ length: 30 }, (_, i) => changedFile(`src/file${String(i).padStart(2, "0")}.ts`, ["one"], [1]));
  await serve(page, { model: checkout, location: sides, answers: answers(many) });
  await page.getByRole("textbox", { name: "Filter files" }).fill("file1");
  await expect(page.getByRole("option")).toHaveCount(10);
  // With the tab's state, which a restart keeps, and not its draft, which only a hidden tab does.
  await expect.poll(() => page.evaluate(() => (window as unknown as { pluginHost: { state: unknown } }).pluginHost.state)).toMatchObject({ filter: "file1" });
});

test("a change to the list keeps the file that is open and the rows that are on screen", async ({ page }) => {
  const named = (n: number, prefix = "src/file") => Array.from({ length: n }, (_, i) => changedFile(`${prefix}${String(i).padStart(3, "0")}.ts`, ["one"], [1]));
  const many = named(120);
  await serve(page, { model: checkout, location: { ...sides, path: "src/file070.ts" }, answers: answers(many) });
  await expect(title(page)).toHaveText("file070.ts");
  const rows = list(page).locator("[data-virtual]");
  const scrollTop = () => rows.evaluate((e) => e.scrollTop);
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const cursorRow = list(page).locator('[data-nav-key="src/file070.ts"]');
  // The list opens on the open file, and the reader scrolls it at once, past that file: it stays where they took it.
  await rows.hover();
  await page.mouse.wheel(0, 2400);
  await expect.poll(scrollTop).toBeGreaterThan(2200);
  const taken = await scrollTop();
  await frames();
  expect(await scrollTop()).toBe(taken);
  await expect(cursorRow).not.toBeInViewport();
  // Away from the cursor's row and back to where it mounts again, off screen: it does not pull the list to it.
  await rows.evaluate((e) => { e.scrollTop = 300; });
  await expect(cursorRow).toHaveCount(0);
  await rows.evaluate((e) => { e.scrollTop = 2400; });
  await expect(cursorRow).toHaveCount(1);
  await frames();
  expect(await scrollTop()).toBe(2400);
  await rows.evaluate((e) => { e.scrollTop = 1800; });
  const topRow = () => rows.evaluate((e) => {
    const box = e.getBoundingClientRect();
    return [...e.querySelectorAll("[data-nav-key]")].find((r) => r.getBoundingClientRect().top >= box.top - 1)?.getAttribute("data-nav-key");
  });
  await expect.poll(topRow).toBe("src/file060.ts");
  // Ten files come in above them.
  await serve(page, { answers: answers([...named(10, "src/a"), ...many], 3) });
  await expect(option(page, "a000.ts")).toHaveCount(0);
  await expect(page.locator(".totals")).toContainText("130 files");
  expect(await topRow()).toBe("src/file060.ts");
  expect(await rows.evaluate((e) => e.scrollTop)).toBe(2100);
  await expect(page.locator('[aria-selected="true"]')).toHaveAttribute("data-nav-key", "src/file070.ts");
  await expect(title(page)).toHaveText("file070.ts");
});

test("a review is of the head that the diff shows, in the app's dialog, and the button waits for it", async ({ page }) => {
  // A review that the view kept itself before the app's dialog took it over goes to the dialog once.
  await page.evaluate(() => { sessionStorage.setItem("draft", JSON.stringify({ review: { text: "Looks right", choice: "request-changes" } })); });
  await page.reload();
  const head = "c".repeat(40);
  const patch = ["diff --git a/a.ts b/a.ts", "--- a/a.ts", "+++ b/a.ts", "@@ -1 +1 @@", "-one", "+two", ""].join("\n");
  await serve(page, {
    model: { repo: "o/r", number: 7 }, location: { seq: 0 },
    answers: {
      "pr.get": {
        commit: { sha: head, baseSha: "b".repeat(40), current: true },
        pullRequest: { number: 7, title: "Seven", head: { sha: head, branch: "seven" }, base: { branch: "main" }, state: "open", author: { login: "someone" }, url: "https://github.com/o/r/pull/7" },
        reviewers: { items: [{ login: "me", kind: "user", requested: true }], more: false }, viewer: { canUpdate: true, canClose: false, canReopen: false },
      },
      "pr.list": { account: { login: "me" }, items: [], more: false },
      "diff.get": {
        base: { kind: "ref", commit: "b".repeat(40) }, head: { kind: "ref", ref: head, commit: head }, items: [], more: false,
        totals: { files: 0, added: 0, deleted: 0 }, skippedNames: 0, refusedFiles: 0, unmatchedPaths: [], etag: "1",
        patch: { text: patch, size: patch.length, offset: 0, truncated: false, mime: "text/x-diff" },
      },
      "diff.file": { exists: true, text: "two\n", truncated: false, binary: false },
    },
  });
  await holdInvokes(page, "pr.review");
  const review = page.getByRole("button", { name: "Review" });
  await review.click();
  await expect(review).toBeDisabled();
  expect((await invoked(page)).at(-1)).toEqual(["pr.review", { repo: "o/r", number: 7, head, body: "Looks right", verdict: "request-changes" }, "ask"]);
  await releaseInvoke(page);
  await expect(review).toBeEnabled();
  await review.click();
  expect((await invoked(page)).at(-1)).toEqual(["pr.review", { repo: "o/r", number: 7, head }, "ask"]);
  await releaseInvoke(page);
  await expect(review).toBeEnabled();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`diff viewer shots (${scheme})`, () => {
    test.use({ deviceScaleFactor: 2 });
    test.skip(!process.env.SHOTS, "SHOTS=<dir>");
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });
    test("opened at a line, which a click quotes", async ({ page }) => {
      await serve(page, { model: checkout, location: { ...sides, path: "src/a.ts", line: 200, seq: 1 }, answers: answers([changedFile("src/a.ts", code, [10, 40, 70, 100, 140, 170, 200, 230, 260, 290])]) });
      // After serve, whose snapshot carries the theme the page opened with.
      if (scheme === "light") await setPluginTheme(page, "github-light");
      await ready(page);
      await page.waitForTimeout(300);
      await shot(page, "opened-at-line");
      await page.locator("diffs-container").locator('[data-column-number="200"]').last().click();
      await page.waitForTimeout(300);
      await shot(page, "marked-line-clicked");
    });
  });
}
