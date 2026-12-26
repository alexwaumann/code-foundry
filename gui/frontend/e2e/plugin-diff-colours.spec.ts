import { expect, test, type Locator, type Page } from "@playwright/test";
import { changedFile, fileRow, line, numbered, openDiffPage, ready, show } from "./diffPage";
import { holdColours, watch } from "./frames";
import { findInPage } from "./pluginPage";

/**
 * A page's Diff shows the text of a large file, and of the first file in a language, before its
 * colours, and nothing but colour may change when these come. Looked at frame by frame, with a real mouse. The app's own diffs are
 * late-colours.spec.ts's.
 */
const long = numbered(3000, (i) => [`export function step${String(i)}(input: number) {`, `  // keeps the running total of step ${String(i)}, so that the next one can go on from where this one stopped, whatever it was given and however long that took`, `  const label = "a string ${String(i)}" + input;`, "", "  return label;", "}"][i % 6] ?? "");
const everyTwentieth = long.flatMap((_, i) => (i % 20 === 2 ? [i + 1] : []));
const selected = (page: Page) => page.evaluate(() => String(getSelection()));
const plain = (box: Locator) => expect(box.locator("[data-content] [data-line] span[style*=color]")).toHaveCount(0);

/** Scrolls with the wheel and selects some text with the mouse. */
async function read(page: Page, down: number): Promise<string> {
  await page.mouse.move(600, 320);
  await page.mouse.wheel(0, down);
  await page.mouse.wheel(60, 0);
  await expect.poll(() => page.getByRole("region").evaluate((el) => el.scrollTop)).toBeGreaterThan(down - 100);
  await page.mouse.move(600, 250);
  await page.mouse.down();
  await page.mouse.move(500, 130, { steps: 5 });
  await page.mouse.up();
  const text = await selected(page);
  expect(text.split("\n").length).toBeGreaterThan(3);
  return text;
}

/** Lets the colours come and expects that they change nothing else. All one colour and upright, the picture before and after must be the same. */
async function nothingMoves(box: Locator, release: () => Promise<void>): Promise<void> {
  await plain(box);
  await box.evaluate((el) => {
    for (const { shadowRoot } of el.querySelectorAll("diffs-container")) {
      const sheet = shadowRoot?.appendChild(document.createElement("style"));
      if (sheet) sheet.textContent = "[data-content] * { color: white !important; font-style: normal !important; }";
    }
  });
  const before = await box.screenshot();
  const watched = watch(box);
  await release();
  expect(await watched).toEqual({ plainAtFirst: true, changes: [] });
  expect((await box.screenshot()).equals(before)).toBe(true);
}

for (const [how, props] of Object.entries({ unified: {}, split: { split: true }, wrapped: { wrap: true } })) {
  test(`nothing but colour changes: ${how}`, async ({ page }) => {
    const release = await holdColours(page);
    const box = await openDiffPage(page);
    await show(page, { files: [changedFile("a.ts", long, everyTwentieth)], ...props });
    await expect(line(page, "a.ts", 3)).toBeVisible();
    const text = await read(page, 700);
    await nothingMoves(box, release);
    expect(await selected(page)).toBe(text);
  });
}

/** The text of the find's marks, in their order. */
const marks = (page: Page) => page.evaluate(() => [...(CSS.highlights.get("cf-page-find") ?? [])].map((range) => (range as Range).toString()).join("|"));

// Haskell: its expressions take WebKit longer to compile than a small diff may wait for its colours
// (diffPool.ts, COMPILE_MS), some of them with the v flag. TypeScript's no longer do.
for (const [how, props] of Object.entries({ unified: {}, split: { split: true }, wrapped: { wrap: true } })) {
  test(`a small file in a language not loaded yet shows its text at once, and nothing but colour changes: ${how}`, async ({ page }) => {
    const release = await holdColours(page);
    const box = await openDiffPage(page);
    await page.evaluate(([file, props]) => {
      const { diffPage } = window as unknown as { diffPage: { show: (props: object) => void; h: (...args: unknown[]) => unknown } };
      const note = diffPage.h("textarea", { "aria-label": "Note", style: { height: 60 } });
      diffPage.show({ files: [file], inserts: [{ path: "a.hs", side: "head", line: 12, content: note }], ...props });
    }, [changedFile("a.hs", numbered(120), numbered(120).flatMap((_, i) => (i % 6 === 2 ? [i + 1] : []))), props] as const);
    await expect(line(page, "a.hs", 12).last()).toBeVisible();
    await page.getByRole("textbox", { name: "Note" }).fill("Why?");
    await findInPage(page, "step2");
    await expect.poll(() => marks(page)).not.toBe("");
    const found = await marks(page);
    const text = await read(page, 300);
    await nothingMoves(box, release);
    expect(await selected(page)).toBe(text);
    await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue("Why?");
    expect(await marks(page)).toBe(found);
  });
}

test("the folded files of a patch stay where they are when the colours of an open one come", async ({ page }) => {
  const release = await holdColours(page);
  const box = await openDiffPage(page);
  const added = (path: string, n: number) => [`diff --git a/${path} b/${path}`, "new file mode 100644", "--- /dev/null", `+++ b/${path}`, `@@ -0,0 +1,${String(n)} @@`, ...long.slice(0, n).map((text) => `+${text}`), ""].join("\n");
  await show(page, { patch: added("open.ts", 900) + added("long.ts", 2500) + added("long-too.ts", 2000) + added("last.ts", 1200) });
  await expect(line(page, "open.ts", 3)).toBeVisible();
  await box.evaluate((el) => { el.scrollTop = 900 * 19 + 36 - 400; });
  // The end of the first, two that are too long to be open, and the start of the last.
  for (const path of ["open.ts", "long.ts", "long-too.ts", "last.ts"]) await expect(fileRow(page, path)).toBeInViewport();
  await expect(fileRow(page, "long.ts")).toHaveAttribute("data-folded", "true");
  await nothingMoves(box, release);
});

/** What each frame has of the rows in view, from now until `says` is on the screen and everything is coloured. */
const frames = (page: Page, says: string) => page.evaluate((says) => new Promise<{ tops: (number | undefined)[]; plain: string[] }>((done) => {
  const tops = new Set<number | undefined>();
  const plain = new Set<string>();
  const look = () => {
    const box = document.querySelector("[role=region]");
    const rows = [...box?.querySelectorAll("diffs-container") ?? []].flatMap(({ shadowRoot }) => [...shadowRoot?.querySelectorAll<HTMLElement>("[data-content] [data-line]") ?? []]);
    tops.add(rows.find((el) => el.textContent.includes("step2000("))?.getBoundingClientRect().top);
    for (const el of rows) if (el.textContent.trim() && !el.querySelector("span[style*=color]")) plain.add(el.textContent);
    if (rows.some((el) => el.textContent.includes(says) && el.querySelector("span[style*=color]")) && !document.querySelector("[data-cf-loading]")) done({ tops: [...tops], plain: [...plain] });
    else requestAnimationFrame(tick);
  };
  const painted = new MessageChannel();
  painted.port1.onmessage = look;
  const tick = () => { painted.port2.postMessage(1); };
  requestAnimationFrame(tick);
}), says);

test("a line that changes in a coloured file leaves the colours and the place of all others", async ({ page }) => {
  const named = long.map((text, i) => (i % 6 === 1 ? `export function step${String(i + 1)}(input: number) {` : text));
  named[1999] = "export function step2000(input: number) {";
  const file = changedFile("a.ts", named, everyTwentieth);
  await openDiffPage(page);
  await show(page, { files: [file], marked: { path: "a.ts", side: "head", start: 2003, end: 2003 }, reveal: 1 });
  await expect(line(page, "a.ts", 2003)).toBeInViewport();
  await ready(page);
  const seen = frames(page, "the edited line");
  const head = file.head.split("\n");
  head[2005] = "const late = 1; // the edited line";
  head.splice(10, 0, "const above = 1;");
  await show(page, { files: [{ ...file, head: head.join("\n") }] });
  const { tops, plain } = await seen;
  expect(tops).toHaveLength(1);
  expect(tops[0]).toBeGreaterThan(0);
  // A new line is plain until it is highlighted.
  expect(plain.filter((text) => !/the edited line|const above/.test(text))).toEqual([]);
});

test("a small diff in a language that was used never shows without its colours", async ({ page }) => {
  await openDiffPage(page);
  const small = (name: string) => [changedFile(`${name}.ts`, numbered(60), [30]), changedFile(`${name}.go`, ["package b", "", "func b() int { return 1 }"], [3])];
  await show(page, { files: small("first") });
  await expect(line(page, "first.ts", 30).locator("span[style*=color]").first()).toBeVisible();
  await expect(line(page, "first.go", 3).locator("span[style*=color]").first()).toBeVisible();
  await show(page, { files: [] });
  await expect(page.locator("diffs-container")).toHaveCount(0);
  const seen = frames(page, "now another");
  await show(page, { files: small("next") });
  expect((await seen).plain).toEqual([]);
});
