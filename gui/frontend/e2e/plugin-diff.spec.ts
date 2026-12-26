import { expect, test, type Locator, type Page } from "@playwright/test";
import { changedFile, fileBox, fileRow, lastTold, line, numbered, openDiffPage, ready, show, textOf, told } from "./diffPage";
import { setPluginTarget, setPluginTheme } from "./pluginPage";

/** What only a browser shows of a page's Diff: scrolling, the mouse, and what the library draws. Its colours are plugin-diff-colours.spec.ts's. */
const steps = numbered(400);
const every = (n: number) => steps.flatMap((_, i) => (i % n === n - 1 ? [i + 1] : []));
const many = () => [changedFile("src/a.ts", steps, every(20)), changedFile("src/b.ts", steps, every(20)), changedFile("src/c.ts", steps, [200])];
/** What the row has moved by since, in pixels. */
const top = (row: Locator) => row.evaluate((el) => el.getBoundingClientRect().top);
const scroll = async (page: Page, by: number) => {
  const box = page.getByRole("region");
  const before = await box.evaluate((el) => el.scrollTop);
  await page.mouse.move(450, 320);
  await page.mouse.wheel(0, by);
  await expect.poll(() => box.evaluate((el) => el.scrollTop)).toBe(before + by);
};
const kept = (page: Page) => page.evaluate(() => JSON.stringify((window as unknown as { pluginHost: { draft: unknown } }).pluginHost.draft));

/** The line at the top, once the page was told of the one that is there: the first whole row below the file's own. */
async function toldTop(page: Page): Promise<number> {
  const first = () => page.evaluate(() => Number([...document.querySelectorAll("diffs-container")].flatMap(({ shadowRoot }) => [...shadowRoot?.querySelectorAll<HTMLElement>("[data-content] [data-line]") ?? []]).find((el) => el.getBoundingClientRect().top >= 36)?.dataset.line));
  await expect.poll(async () => (await first()) - ((await lastTold(page, "tops") as { line?: number } | undefined)?.line ?? 0)).toBe(0);
  return first();
}

test("the place and the folded files are kept across a reload and another target", async ({ page }) => {
  await openDiffPage(page);
  const [a, b, c] = many();
  const files = [c, a, b].flatMap((file) => file ?? []);
  await show(page, { files });
  await ready(page);
  await fileRow(page, "src/c.ts").click();
  await expect(fileRow(page, "src/c.ts")).toHaveAttribute("data-folded", "true");
  await scroll(page, 3000);
  // What is told is kept too.
  const row = line(page, "src/a.ts", (await toldTop(page)) + 1);
  await expect(row).toBeInViewport();
  const was = await top(row);
  await expect.poll(() => kept(page)).toContain('"path":"src/a.ts"');
  await page.reload();
  await page.waitForFunction(() => "diffPage" in window);
  await show(page, { files });
  await expect.poll(() => top(row)).toBe(was);
  // Another target has its own, and what is given again for it starts at the top.
  await setPluginTarget(page, "other");
  await expect(line(page, "src/c.ts", 200)).toBeInViewport();
  expect(await page.getByRole("region").evaluate((el) => el.scrollTop)).toBe(0);
});

test("the line at the top stays there when files change above it, and when the box gets narrower", async ({ page }) => {
  await openDiffPage(page);
  const files = many();
  await show(page, { files, wrap: true, marked: { path: "src/b.ts", side: "head", start: 160, end: 160 }, reveal: 1 });
  await ready(page);
  const row = line(page, "src/b.ts", 160);
  await expect(row).toBeInViewport();
  const was = await top(row);
  const [a, b, c] = files;
  if (!a || !b || !c) throw new Error("no files");
  const longer = (file: typeof a, n: number) => ({ ...file, head: textOf([...numbered(n, (i) => `const new${String(i)} = 1;`), ...file.head.trimEnd().split("\n")]) });
  await show(page, { files: [changedFile("src/0.ts", steps, every(10)), longer(a, 7), longer(b, 3), c] });
  const now = line(page, "src/b.ts", 163);
  await expect(now).toContainText("step160 ");
  await expect.poll(() => top(now)).toBe(was);
  const first = await toldTop(page);
  await page.setViewportSize({ width: 330, height: 640 });
  await expect.poll(() => now.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(19);
  await expect.poll(async () => (await lastTold(page, "tops") as { line: number }).line).toBe(first);
});

test("a mark is tinted and scrolled to on either side, in a folded file, and among lines that are left out", async ({ page }) => {
  await openDiffPage(page);
  const files = many();
  await show(page, { files });
  await ready(page);
  const to = async (path: string, side: "base" | "head", start: number, end = start) => {
    await show(page, { marked: { path, side, start, end }, reveal: `${path}${side}${String(start)}` });
    const row = line(page, path, start, side);
    await expect(row).toBeInViewport();
    await expect(row).toHaveAttribute("data-selected-line", /./);
    return row;
  };
  // A third down.
  const third = await to("src/b.ts", "base", 200);
  await expect.poll(async () => Math.abs((await top(third)) - 640 / 3)).toBeLessThan(5);
  await to("src/b.ts", "head", 200, 203);
  await to("src/c.ts", "head", 100);
  await page.getByRole("button", { name: "Fold src/c.ts" }).click();
  await expect(line(page, "src/c.ts", 200)).toHaveCount(0);
  await to("src/c.ts", "base", 200);
  await show(page, { marked: { path: "src/a.ts" }, reveal: "file" });
  await expect.poll(() => top(fileRow(page, "src/a.ts"))).toBe(0);
  // The same value does not scroll again, and nor does a page that comes back.
  await scroll(page, 500);
  await show(page, { marked: { path: "src/a.ts" } });
  await expect.poll(() => kept(page)).toContain('"reveal":"file"');
  await expect.poll(() => top(fileRow(page, "src/a.ts"))).toBe(0);
  expect(await page.getByRole("region").evaluate((el) => el.scrollTop)).toBe(500);
});

test("a click on the marked lines makes them the reader's selection, and another takes it away", async ({ page }) => {
  await openDiffPage(page);
  await show(page, { files: [changedFile("a.ts", ["one", "two", "three", "four"], [2])], onSelect: null });
  await page.evaluate(() => { const { diffPage } = window as unknown as { diffPage: { selected: unknown[]; show: (props: object) => void } }; diffPage.show({ onSelect: (lines: unknown) => diffPage.selected.push(lines) }); });
  await show(page, { marked: { path: "a.ts", side: "head", start: 2, end: 2 }, reveal: 1 });
  await ready(page);
  const number = fileBox(page, "a.ts").locator('[data-column-number="2"]').last();
  await number.click();
  await expect.poll(() => lastTold(page, "selected")).toEqual({ path: "a.ts", side: "head", start: 2, end: 2, endSide: undefined, text: "+two // now another" });
  await number.click();
  await expect.poll(() => lastTold(page, "selected")).toBeNull();
  // The page's mark is still there.
  await expect(line(page, "a.ts", 2)).toHaveAttribute("data-selected-line", /./);
});

test("lines are selected by their numbers and by their text, as a patch has them", async ({ page }) => {
  await openDiffPage(page);
  await show(page, { files: [changedFile("a.ts", ["one", "two", "three", "four"], [2])], onSelect: null });
  await page.evaluate(() => { const { diffPage } = window as unknown as { diffPage: { selected: unknown[]; show: (props: object) => void } }; diffPage.show({ onSelect: (lines: unknown) => diffPage.selected.push(lines) }); });
  await ready(page);
  const box = fileBox(page, "a.ts");
  const number = (n: number) => box.locator(`[data-column-number="${String(n)}"]`);
  await number(1).click();
  await expect.poll(() => lastTold(page, "selected")).toEqual({ path: "a.ts", side: "head", start: 1, end: 1, endSide: undefined, text: " one" });
  await number(1).dragTo(number(3));
  await expect.poll(() => lastTold(page, "selected")).toMatchObject({ start: 1, end: 3, text: " one\n-two\n+two // now another\n three" });
  // As text, from the line that went to the one after, and up again into the numbers.
  const drag = async (from: Locator, to: Locator, x = 40) => {
    const [a, b] = [await from.boundingBox(), await to.boundingBox()];
    if (!a || !b) throw new Error("no box");
    await page.mouse.move(a.x + 30, a.y + 9);
    await page.mouse.down();
    await page.mouse.move(b.x + x, b.y + 9, { steps: 4 });
    await page.mouse.up();
  };
  await drag(line(page, "a.ts", 2, "base"), line(page, "a.ts", 3));
  await expect.poll(() => lastTold(page, "selected")).toMatchObject({ side: "base", start: 2, end: 3, endSide: "head", text: "-two\n+two // now another\n three" });
  await expect(box.locator("[data-selected-line]")).toHaveCount(0);
  await drag(line(page, "a.ts", 4), line(page, "a.ts", 2), -30);
  await expect.poll(() => lastTold(page, "selected")).toMatchObject({ side: "head", start: 2, end: 4, text: "+two // now another\n three\n four" });
  await page.mouse.click(600, 400);
  await expect.poll(() => lastTold(page, "selected")).toBeNull();
});

test("what a page puts under a line scrolls with it and is the page's own", async ({ page }) => {
  await openDiffPage(page);
  await page.evaluate((file) => {
    const { diffPage } = window as unknown as { diffPage: { show: (props: object) => void; h: (...args: unknown[]) => unknown } };
    const field = (label: string) => diffPage.h("textarea", { "aria-label": label, style: { height: 80 } });
    diffPage.show({ files: [file], split: true, inserts: [{ path: "a.ts", side: "head", line: 20, content: field("New side") }, { path: "a.ts", side: "base", line: 20, key: "2", content: field("Old side") }, { path: "a.ts", side: "head", line: 12, content: field("Not shown") }] });
  }, changedFile("a.ts", steps, every(20)));
  const note = page.getByRole("textbox", { name: "New side" });
  await note.fill("Why?");
  await expect(page.getByRole("textbox", { name: "Old side" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Not shown" })).toHaveCount(0);
  const [at, row] = [await top(note), await top(line(page, "a.ts", 20).last())];
  expect(at).toBeGreaterThan(row);
  await scroll(page, 100);
  expect(at - await top(note)).toBe(100);
  await expect(note).toHaveValue("Why?");
});

test("the rest of a patch's file is read when the reader asks for it, and a failure is told", async ({ page }) => {
  await openDiffPage(page);
  const text = numbered(60, (i) => `line ${String(i)}`);
  const patch = ["diff --git a/a.txt b/a.txt", "--- a/a.txt", "+++ b/a.txt", "@@ -29,3 +29,3 @@", " line 29", "-line thirty", "+line 30", " line 31", ""].join("\n");
  await page.evaluate(([patch, whole]) => {
    const { diffPage } = window as unknown as { diffPage: { show: (props: object) => void } };
    let asked = 0;
    diffPage.show({ files: [{ path: "a.txt", status: "modified", patch, expand: () => (++asked > 1 ? Promise.resolve(whole) : Promise.reject(new Error("no connection"))) }] });
  }, [patch, textOf(text)] as const);
  await ready(page);
  const more = fileBox(page, "a.txt").locator("[data-expand-button]").first();
  // Beside its icon, whose inside Playwright takes for something in front.
  await more.click({ position: { x: 3, y: 3 } });
  await expect(fileRow(page, "a.txt")).toContainText("no connection");
  await more.click({ position: { x: 3, y: 3 } });
  await expect(line(page, "a.txt", 28)).toBeVisible();
  await expect(fileRow(page, "a.txt")).not.toContainText("no connection");
  // Also by a link to one of them.
  await show(page, { marked: { path: "a.txt", side: "base", start: 55, end: 55 }, reveal: 1 });
  await expect(line(page, "a.txt", 55)).toBeInViewport();
});

test("files are read as they come into view, two at a time", async ({ page }) => {
  await openDiffPage(page);
  await page.evaluate((text) => {
    const { diffPage } = window as unknown as { diffPage: { show: (props: object) => void } };
    const asked: string[] = [];
    // Short files: the first one read, drawn at once, leaves the next ones in view.
    const state = { files: Array.from({ length: 30 }, (_, i): object => { const path = `f${String(i)}.ts`; return { path, status: "added", added: 3, deleted: 0, load: () => { asked.push(path); } }; }) };
    diffPage.show({ name: "Long", folded: { "f1.ts": true }, files: state.files });
    Object.assign(window, { asked, give: (path: string) => {
      state.files = state.files.map((file) => ((file as { path: string }).path === path ? { path, status: "added", base: null, head: text } : file));
      diffPage.show({ files: state.files });
    } });
  }, textOf(numbered(3)));
  const asked = () => page.evaluate(() => (window as unknown as { asked: string[] }).asked);
  const give = (path: string) => page.evaluate((path) => { (window as unknown as { give: (path: string) => void }).give(path); }, path);
  await expect.poll(asked).toEqual(["f0.ts", "f2.ts"]);
  await give("f0.ts");
  await expect.poll(asked).toEqual(["f0.ts", "f2.ts", "f3.ts"]);
  await page.getByRole("region").evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(fileRow(page, "f29.ts")).toBeInViewport();
  await give("f2.ts");
  await give("f3.ts");
  await expect.poll(async () => (await asked()).length).toBe(5);
  expect((await asked()).slice(3).every((path) => Number(path.slice(1, -3)) > 10)).toBe(true);
});

test("the theme changes under it, dark to light", async ({ page }) => {
  await openDiffPage(page);
  await show(page, { files: [changedFile("a.ts", numbered(30), [10])] });
  await ready(page);
  const looks = () => line(page, "a.ts", 10).evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el.querySelector("span[style*=color]") as Element).color]);
  const dark = await looks();
  await setPluginTheme(page, "github-light");
  const light = await looks();
  expect(light[0]).not.toBe(dark[0]);
  expect(light[1]).not.toBe(dark[1]);
  await fileRow(page, "a.ts").click();
  expect(await told(page, "folds")).toEqual([["a.ts", true]]);
});

test("a path that is cut off is told whole on hover, and one that is not is not", async ({ page }) => {
  await openDiffPage(page, { width: 420, height: 640 });
  const long = "src/components/with/many/folders/and/a-name-that-is-long.ts";
  await show(page, { files: [changedFile(long, steps, [200]), changedFile("a.ts", steps, [200])] });
  await ready(page);
  await page.getByText("a-name-that-is-long.ts").hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toHaveText(long);
  await expect(tip).toBeInViewport({ ratio: 1 });
  await page.getByText("a.ts", { exact: true }).hover();
  await expect(tip).toHaveCount(0);
});

test("a patch's files are shown whole, and one that cannot be read is told once", async ({ page }) => {
  await openDiffPage(page);
  const patch = (path: string) => [`--- a/${path}`, `+++ b/${path}`, "@@ -60,3 +60,3 @@", ` ${steps[59] ?? ""}`, "-old", `+${steps[60] ?? ""}`, ` ${steps[61] ?? ""}`, ""].join("\n");
  // The first cannot be read at first, and the last does not say how.
  await page.evaluate(([a, b, c, whole]) => {
    const { diffPage } = window as unknown as { diffPage: { show: (props: object) => void } };
    Object.assign(window, { asked: 0 });
    const fails = () => (++(window as unknown as { asked: number }).asked > 1 ? Promise.resolve(whole) : Promise.reject(new Error("no connection")));
    diffPage.show({ split: true, files: [{ path: "a.ts", patch: a, expand: fails }, { path: "b.ts", patch: b, expand: () => Promise.resolve(whole) }, { path: "c.ts", patch: c }] });
  }, [patch("a.ts"), patch("b.ts"), patch("c.ts"), textOf(steps)] as const);
  const asked = () => page.evaluate(() => (window as unknown as { asked: number }).asked);
  // An unchanged line is on both sides.
  const first = (path: string) => line(page, path, 1).last();
  await ready(page);
  await show(page, { whole: true });
  await expect(fileRow(page, "a.ts")).toContainText("no connection");
  await expect(first("b.ts")).toBeInViewport();
  // Drawn again, but not asked for again.
  await show(page, { wrap: true });
  await expect(first("b.ts")).toBeInViewport();
  expect(await asked()).toBe(1);
  await show(page, { whole: false });
  await expect(first("b.ts")).toHaveCount(0);
  await expect(fileRow(page, "c.ts")).not.toContainText("cannot be read");
  await show(page, { whole: true });
  await expect(first("a.ts")).toBeInViewport();
  expect(await asked()).toBe(2);
});

test("asking for all lines of a file that cannot give more shows it as it is", async ({ page }) => {
  await openDiffPage(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // What a reader left on at a file that could.
  await show(page, { whole: true, files: [{ path: "icon.png", status: "added", binary: true }] });
  await expect(fileRow(page, "icon.png")).toContainText("Binary file");
  await show(page, { files: [{ path: "gone.ts", status: "deleted", patch: "--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n" }] });
  await expect(line(page, "gone.ts", 1, "base")).toContainText("old");
  await ready(page);
  expect(errors).toEqual([]);
});

test("the line at the top stays there when the lines around the changes come and go", async ({ page }) => {
  await openDiffPage(page);
  await page.evaluate(([patch, whole]) => {
    (window as unknown as { diffPage: { show: (props: object) => void } }).diffPage.show({ files: [{ path: "a.ts", patch, expand: () => Promise.resolve(whole) }] });
  }, [["--- a/a.ts", "+++ b/a.ts", "@@ -101,80 +101,80 @@", "-old", ...steps.slice(100, 180).map((text, i) => (i ? " " : "+") + text), ""].join("\n"), textOf(steps)] as const);
  await ready(page);
  await scroll(page, 600);
  const told = await toldTop(page);
  const row = line(page, "a.ts", told + 2);
  const was = await top(row);
  await show(page, { whole: true });
  await expect.poll(() => page.getByRole("region").evaluate((el) => el.scrollTop)).toBeGreaterThan(1500);
  await expect.poll(() => top(row)).toBe(was);
  await show(page, { whole: false });
  await expect.poll(() => page.getByRole("region").evaluate((el) => el.scrollTop)).toBeLessThan(1000);
  await expect.poll(() => top(row)).toBe(was);
});

test("a mark after the last part of a patch is read and scrolled to", async ({ page }) => {
  await openDiffPage(page);
  await page.evaluate(([patch, whole]) => {
    (window as unknown as { diffPage: { show: (props: object) => void } }).diffPage.show({
      files: [{ path: "a.ts", patch, expand: () => Promise.resolve(whole) }], marked: { path: "a.ts", side: "head", start: 300, end: 300 }, reveal: 1,
    });
  }, [["--- a/a.ts", "+++ b/a.ts", "@@ -1,2 +1,2 @@", "-old", `+${steps[0] ?? ""}`, ` ${steps[1] ?? ""}`, ""].join("\n"), textOf(steps)] as const);
  const row = line(page, "a.ts", 300);
  await expect(row).toBeInViewport();
  await expect(row).toHaveAttribute("data-selected-line", /./);
});
