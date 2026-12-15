import { expect, test, type Locator, type Page } from "@playwright/test";
import { CF, mockPost, mockUrl, openApp, resetMock } from "./fixtures";
import { openShellApp } from "./shell";
import { diffTab, seedBeside, setPaneSize } from "./shell-surfaces";

/**
 * The text of a large diff and a large file shows before its colours. When these come, nothing
 * but colour may change, whatever the reader is doing: looked at frame by frame, with real
 * keys and a real mouse. Plugin pages' Code is plugin-code-colours.spec.ts's.
 */
const FILE = "src/app.ts";
const NAME = `${CF}/${FILE}`;
const old = Array.from({ length: 3000 }, (_, i) => [`export function step${String(i)}(input: number) {`, `  // keeps the running total of step ${String(i)}, so that the next one can go on from where this one stopped, whatever it was given and however long that took to add up to here`, `  const label = "a string ${String(i)}" + input;`, "", "  return label;", "}"][i % 6] ?? "");
/** One line in twenty is another. */
const now = old.map((line, i) => (i % 20 === 2 ? line.replace("a string", "another text") : line));
const textOf = (lines: readonly string[]) => `${lines.join("\n")}\n`;

const base64 = (s: string) => Buffer.from(s).toString("base64");
async function seed(before: string, working: string, path = NAME): Promise<void> {
  const res = await fetch(`${mockUrl}/__mock/compare/fixture`, { method: "POST", body: JSON.stringify({ path, base: base64(before), working: base64(working) }) });
  expect(res.ok).toBe(true);
}

/**
 * Keeps large texts without colours until the returned function is called: the turns in which
 * they are highlighted (pagelib/code/turns.ts) do not come. Nothing else posts a 0.
 */
async function holdColours(page: Page): Promise<() => Promise<void>> {
  await page.addInitScript(() => {
    let held: MessagePort[] | null = [];
    const posts = Object.getOwnPropertyDescriptor(MessagePort.prototype, "postMessage")?.value as (...args: unknown[]) => void;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
      if (held && args[0] === 0) held.push(this);
      else Reflect.apply(posts, this, args);
    };
    Object.assign(window, {
      __letColoursCome: () => {
        const ports = held ?? [];
        held = null;
        for (const port of ports) port.postMessage(0);
      },
    });
  });
  return () => page.evaluate("__letColoursCome()");
}

const diff = (page: Page) => page.getByTestId("diff-code");
const row = (within: Locator, line: number) => within.locator(`[data-content] [data-line="${String(line)}"]`).last();
const coloured = (within: Locator) => expect(within.locator("[data-content] [data-line] span[style*=color]").first()).toBeAttached();
const plain = (within: Locator) => expect(within.locator("[data-content] [data-line] span[style*=color]")).toHaveCount(0);
const selected = (page: Page) => page.evaluate(() => String(getSelection()));

interface Seen {
  /** What differed from the first frame, colour aside: the frame, the part, before and after. */
  changes: string[];
  plainAtFirst: boolean;
}

/** Looks at the view after each frame is painted, until its rows have had their colours for a while. */
const watch = (within: Locator) => within.evaluate((box) => new Promise<Seen>((done) => {
  const root = box.querySelector("diffs-container")?.shadowRoot;
  const scroller = [box, ...box.querySelectorAll<HTMLElement>("*")].find((el) => /auto|scroll/.test(getComputedStyle(el).overflowY)) as HTMLElement;
  if (!root) throw new Error("nothing is drawn");
  let first: Map<string, string> | null = null;
  const changes: string[] = [];
  let frame = 0;
  let after = 0;
  let plainAtFirst = false;
  const look = () => {
    const rows = [...root.querySelectorAll<HTMLElement>("[data-line], [data-column-number], [data-separator]")];
    const code = rows.filter((el) => el.dataset.line !== undefined && el.textContent.trim() !== "");
    const has = code.length > 0 && code.every((el) => el.querySelector("span[style*=color]"));
    const now = new Map<string, unknown>([
      ["scroll", [scroller.scrollTop, scroller.scrollHeight]],
      ["sideways", [...root.querySelectorAll("[data-code]")].map((el) => [el.scrollLeft, el.scrollWidth])],
      ["selection", String(getSelection())],
      ["focus", document.activeElement?.getAttribute("data-testid")],
      ...rows.map((el, i): [string, unknown] => { const at = el.getBoundingClientRect(); return [`row ${String(i)}`, [el.dataset.line, el.dataset.lineIndex, at.x, at.y, at.width, at.height]]; }),
    ].map(([part, is]) => [part as string, JSON.stringify(is)]));
    if (!first) {
      first = now as Map<string, string>;
      plainAtFirst = !code.some((el) => el.querySelector("span[style*=color]"));
    }
    for (const part of new Set([...first.keys(), ...now.keys()])) {
      if (first.get(part) !== now.get(part) && changes.length < 10) changes.push(`${String(frame)} ${part}: ${String(first.get(part))} -> ${String(now.get(part))}`);
    }
    frame++;
    if (has && ++after > 30) done({ changes, plainAtFirst });
    else requestAnimationFrame(tick);
  };
  const painted = new MessageChannel();
  painted.port1.onmessage = look;
  const tick = () => { painted.port2.postMessage(1); };
  tick();
}));

async function openDiff(page: Page, style: "unified" | "split"): Promise<Locator> {
  await seed(textOf(old), textOf(now));
  await page.addInitScript((diffStyle) => { localStorage.setItem("code-foundry.codeView", JSON.stringify({ state: { diffStyle, wrap: false }, version: 1 })); }, style);
  await seedBeside("s-1", [diffTab("s-1")]);
  await openShellApp(page);
  await setPaneSize(page, "p-2", 760);
  await page.locator(`[data-nav-key="f:${FILE}"]`).click();
  await expect(page.getByTestId("diff-file")).toHaveAttribute("data-path", FILE);
  await expect(row(diff(page), 3)).toBeVisible();
  return diff(page);
}

async function openFile(page: Page): Promise<Locator> {
  await openShellApp(page);
  await page.evaluate(`__cfModule("/src/stores/filePanel.ts").then((m) => m.openFileInPanel("current", ${JSON.stringify({ project: "repo-cf", base: CF, path: FILE })}))`);
  const code = page.getByTestId("file-tab").getByTestId("file-code");
  await expect(row(code, 3)).toBeVisible();
  return code;
}

const sideways = (within: Locator) => within.locator("[data-code]").evaluateAll((els) => Math.max(...els.map((el) => el.scrollLeft)));

/** Scrolls with the wheel, down and to the side. */
async function scrollTo(page: Page, within: Locator): Promise<void> {
  const box = await within.boundingBox();
  if (!box) throw new Error("no box");
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2);
  await page.mouse.wheel(0, 700);
  await page.mouse.wheel(60, 0);
  await expect.poll(() => within.evaluate((el) => [el, ...el.querySelectorAll("*")].some((e) => e.scrollTop > 600))).toBe(true);
  await expect.poll(() => sideways(within)).toBe(60);
}

/** Two points in the code, some rows apart, as a reader drags from one to the other. */
async function ends(within: Locator): Promise<{ from: { x: number; y: number }; to: { x: number; y: number } }> {
  const box = await within.boundingBox();
  if (!box) throw new Error("no box");
  return { from: { x: box.x + box.width * 0.8, y: box.y + 220 }, to: { x: box.x + box.width * 0.7, y: box.y + 130 } };
}

test.beforeEach(async ({ page }) => {
  await resetMock();
  await page.setViewportSize({ width: 1440, height: 900 });
});

for (const view of ["unified diff", "split diff", "file"] as const) {
  test(`nothing but colour changes: ${view}`, async ({ page }) => {
    const release = await holdColours(page);
    if (view === "file") await seed(textOf(old), textOf(now));
    const code = view === "file" ? await openFile(page) : await openDiff(page, view === "split diff" ? "split" : "unified");
    if (view !== "file") {
      await expect(row(code, 10)).toHaveCount(0);
      await code.locator("[data-expand-button]").first().click();
      await expect(row(code, 10)).toBeVisible();
    }
    await scrollTo(page, code);
    const { from, to } = await ends(code);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    const text = await selected(page);
    expect(text.split("\n").length).toBeGreaterThan(3);
    await plain(code);
    // All one colour and upright, the two pictures must be the same.
    await code.evaluate((el) => {
      const sheet = el.querySelector("diffs-container")?.shadowRoot?.appendChild(document.createElement("style"));
      if (sheet) sheet.textContent = "[data-content] * { color: white !important; font-style: normal !important; }";
    });
    const before = await code.screenshot();
    const watched = watch(code);
    await release();
    const seen = await watched;
    expect(seen).toEqual({ plainAtFirst: true, changes: [] });
    expect(await selected(page)).toBe(text);
    expect((await code.screenshot()).equals(before)).toBe(true);
  });
}

test("a selection being made goes on from where it began", async ({ page }) => {
  const release = await holdColours(page);
  const code = await openDiff(page, "unified");
  await scrollTo(page, code);
  const { from, to } = await ends(code);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  const half = await selected(page);
  await plain(code);
  await release();
  await coloured(code);
  expect(await selected(page)).toBe(half);
  await page.mouse.move(to.x, to.y - 40, { steps: 5 });
  await page.mouse.up();
  const whole = await selected(page);
  expect(whole.endsWith(half)).toBe(true);
  expect(whole.length).toBeGreaterThan(half.length);
});

test("typing in the composer loses no key", async ({ page }) => {
  const release = await holdColours(page);
  const code = await openDiff(page, "unified");
  const composer = page.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await composer.click();
  await page.keyboard.type("half of it ");
  await plain(code);
  await release();
  await page.keyboard.type("and the rest, while the colours come", { delay: 15 });
  await coloured(code);
  await page.keyboard.type(".");
  await expect(composer).toHaveText("half of it and the rest, while the colours come.");
});

test("lines picked for a comment, and the comment, stay", async ({ page }) => {
  await mockPost("ember?enabled=true&versions=2");
  const path = `${CF}/docs/release-notes/0.20.ts`;
  await seed(textOf(old), textOf(now), path);
  const release = await holdColours(page);
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  await chat.getByRole("button", { name: "Go to result for Add release notes for 0.20" }).last().click();
  await chat.getByRole("region", { name: "Add release notes for 0.20" }).getByRole("button", { name: "Open preview" }).click();
  const panel = chat.getByRole("complementary", { name: "Preview" });
  await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.done", { id:"t-1a2b3c4d", outcome:"Done." }, {quiet:true}))`);
  await panel.getByRole("combobox", { name: "Saved file" }).click();
  await page.getByRole("option", { name: /0\.20\.ts/ }).click();
  const code = panel.getByTestId("diff-code");
  await code.locator('[data-column-number="4"]').last().dragTo(code.locator('[data-column-number="5"]').last());
  const comment = panel.getByRole("textbox", { name: "Comment" });
  await expect(comment).toBeFocused();
  await page.keyboard.type("Why is ths?");
  for (const key of ["ArrowLeft", "ArrowLeft"]) await page.keyboard.press(key);
  await plain(code);
  const marked = () => code.locator("[data-selected-line]").evaluateAll((els) => els.map((el) => el.textContent));
  const lines = await marked();
  expect(lines.length).toBeGreaterThan(1);
  const watched = watch(code);
  await release();
  const seen = await watched;
  expect(seen).toEqual({ plainAtFirst: true, changes: [] });
  expect(await marked()).toEqual(lines);
  await page.keyboard.type("i");
  await expect(comment).toHaveValue("Why is this?");
});

test("the editor opens before the colours, and what is typed stays as they come", async ({ page }) => {
  await seed(textOf(old), textOf(now));
  const release = await holdColours(page);
  const code = await openFile(page);
  await scrollTo(page, code);
  await page.getByTestId("file-edit").click();
  const editor = code.locator('[data-content][contenteditable="true"]');
  await expect(editor).toBeVisible();
  const at = await editor.locator("[data-line]").evaluateAll((els) => Number(els.filter((el) => el.textContent.includes("const label") && el.getBoundingClientRect().top > 300)[0]?.getAttribute("data-line")));
  const line = editor.locator(`[data-line="${String(at)}"]`);
  const was = await line.textContent();
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" // one");
  // The editor colours from the line it changed on; the ones above wait.
  const above = editor.locator(`[data-line="${String(at - 1)}"] span[style*=color]`);
  await expect(above).toHaveCount(0);
  const scrolled = async () => [await code.evaluate((el) => Math.max(...[el, ...el.querySelectorAll("*")].map((e) => e.scrollTop))), await sideways(code)];
  const place = await scrolled();
  await release();
  await page.keyboard.type(" two three four", { delay: 15 });
  await expect(above).not.toHaveCount(0);
  await page.keyboard.type(" five");
  await expect(line).toHaveText(`${was ?? ""} // one two three four five`);
  expect(await scrolled()).toEqual(place);
  await expect.poll(async () => {
    await page.keyboard.press("Meta+z");
    return line.textContent();
  }).toBe(was);
});

test("a draft come back to before its colours can be typed in, and undone", async ({ page }) => {
  await seed(textOf(old), textOf(now));
  const release = await holdColours(page);
  const code = await openFile(page);
  await page.getByTestId("file-edit").click();
  const line = code.locator('[data-content][contenteditable="true"] [data-line="2"]');
  const was = await line.textContent();
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" // one");
  await page.evaluate(`__cfModule("/src/stores/filePanel.ts").then((m) => m.openFileInPanel("current", ${JSON.stringify({ project: "repo-cf", base: CF, path: "README.md" })}))`);
  await expect(line).toHaveCount(0);
  await page.locator('[data-testid="shell-tab"][data-kind="file"] [role="tab"]', { hasText: "app.ts" }).click();
  await expect(line).toHaveText(`${was ?? ""} // one`);
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" two");
  const last = code.locator('[data-line="30"] span[style*=color]');
  await release();
  await page.keyboard.type(" three", { delay: 15 });
  await expect(last).not.toHaveCount(0);
  await expect(line).toHaveText(`${was ?? ""} // one two three`);
  await expect.poll(async () => {
    await page.keyboard.press("Meta+z");
    return line.textContent();
  }).toBe(was);
});

test("find keeps its match", async ({ page }) => {
  await seed(textOf(old), textOf(now));
  const release = await holdColours(page);
  const code = await openFile(page);
  await scrollTo(page, code);
  await code.focus();
  await page.keyboard.press("Meta+f");
  const input = page.getByTestId("file-find").locator("input");
  await input.fill("label");
  await page.keyboard.press("Enter");
  const painted = () => page.evaluate(() => {
    const now = [...(CSS as unknown as { highlights: Map<string, Iterable<AbstractRange>> }).highlights.get("cf-file-find-current") ?? []][0];
    if (!now) return null;
    const range = document.createRange();
    range.setStart(now.startContainer, now.startOffset);
    range.setEnd(now.endContainer, now.endOffset);
    const at = range.getBoundingClientRect();
    return [range.toString(), at.x, at.y, at.width];
  });
  await expect.poll(painted).toContain("label");
  const match = await painted();
  await plain(code);
  const watched = watch(code);
  await release();
  const seen = await watched;
  expect(seen).toEqual({ plainAtFirst: true, changes: [] });
  expect(await painted()).toEqual(match);
  await expect(input).toBeFocused();
});

test("a file that grows large keeps the reader's place and its colours in every frame", async ({ page }) => {
  const short = textOf(now.slice(0, 780));
  await seed(short, short);
  const code = await openFile(page);
  await coloured(code);
  await scrollTo(page, code);
  const seen = code.evaluate((box) => new Promise<string[]>((done) => {
    const root = () => box.querySelector("diffs-container")?.shadowRoot;
    const scroller = [box, ...box.querySelectorAll<HTMLElement>("*")].find((el) => /auto|scroll/.test(getComputedStyle(el).overflowY)) as HTMLElement;
    const { top, bottom } = scroller.getBoundingClientRect();
    const height = scroller.scrollHeight;
    const looks = new Set<string>();
    let after = 0;
    const painted = new MessageChannel();
    painted.port1.onmessage = () => {
      const rows = [...root()?.querySelectorAll<HTMLElement>("[data-content] [data-line]") ?? []].filter((el) => { const at = el.getBoundingClientRect(); return at.bottom > top && at.top < bottom; });
      looks.add(JSON.stringify([scroller.scrollTop, rows.map((el) => [el.dataset.line, el.getBoundingClientRect().top]), rows.filter((el) => el.textContent.trim() && !el.querySelector("span[style*=color]")).length]));
      if (scroller.scrollHeight > height && ++after > 30) done([...looks]);
      else requestAnimationFrame(() => { painted.port2.postMessage(1); });
    };
    painted.port2.postMessage(1);
  }));
  await seed(short, textOf(now.slice(0, 1200)));
  expect(await seen).toHaveLength(1);
});
