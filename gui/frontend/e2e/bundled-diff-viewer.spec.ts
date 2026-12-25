import { expect, test, type Page } from "@playwright/test";
import { changedFile, numbered, ready, textOf } from "./diffPage";
import { invoked, openPluginPage, serve, type Served } from "./pluginPage";

/**
 * The bundled diff viewer (plugins/bundled/diff-viewer) in a browser: where the list is at each
 * width, how much of a long one is drawn, one document from file to file, the lines that go to
 * the message, and a pull request's file with more of it around a change. What it makes of sides,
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
  // One that did not change, above the one that will.
  const top = (await line(page, 118).boundingBox())?.y;
  await serve(page, { answers: answers([changedFile("src/a.ts", code, [10, 60, 120, 121, 180, 240])], 3) });
  await expect(line(page, 121)).toContainText("now another");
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

test("what went wrong with an action stays until the reader takes it away", async ({ page }) => {
  await serve(page, { model: checkout, location: sides, answers: { ...answers(files), "file.open": "there is nothing at /r/docs/guide.md" } });
  await ready(page);
  await page.getByRole("button", { name: "Open file" }).click();
  const notice = page.locator(".notice");
  await expect(notice).toHaveText("there is nothing at /r/docs/guide.md");
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toHaveCount(0);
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
    model: { repo: "o/r", number: 7, threadId: "s-1" }, location: { path: "src/a.ts", seq: 1 },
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
  await ready(page);
  await expect(line(page, 38)).toHaveCount(0);
  // Beside its icon, whose inside Playwright takes for something in front.
  await page.locator("diffs-container").locator("[data-expand-button]").first().click({ position: { x: 3, y: 3 } });
  await expect(line(page, 38)).toHaveText(code[37] ?? "");
  const number = page.locator("diffs-container").locator('[data-column-number="40"]').last();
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
});
