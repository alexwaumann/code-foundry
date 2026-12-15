import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { openPluginPage, showFile, writeFile } from "./pluginPage";

/**
 * What a reader may notice when the colours of a large file come after its text: colour, and
 * nothing else. Looked at frame by frame in the bundled file viewer, when a file is opened and
 * when one line of a coloured file changes.
 */
const LINES = 12_000;
const PATH = "/r/long.ts";
const lines = () => Array.from({ length: LINES }, (_, i) => [
  `export const step${String(i)} = (input: number) => input !== ${String(i)} && input >= 2`,
  `  // keeps the running total of step ${String(i)}, so that the next one can go on from it and nobody has to count again`,
  `  if (next === "a string ${String(i)}") return next ?? { a: 1 }`, "}"][i % 4] ?? "");
const CHUNKS = fileURLToPath(new URL("../../../internal/pagelib/dist/chunks/", import.meta.url));
/** Keeps TypeScript without colours, in Code and in Markdown, until the returned function is called: what they are made with does not load. */
async function holdColours(page: Page): Promise<() => void> {
  const makers = readdirSync(CHUNKS).filter((name) => /scopeName\\?":\\?"source\.ts\\?"|hljs-/.test(readFileSync(CHUNKS + name, "utf8")));
  expect(makers.length).toBeGreaterThanOrEqual(2);
  let release: () => void = () => undefined;
  const held = new Promise<void>((done) => { release = done; });
  await page.route((url) => makers.some((name) => url.pathname.endsWith(`/${name}`)), async (route) => {
    await held;
    await route.fallback();
  });
  return release;
}

/** Another line 2,991, and one more line far above it. */
const edited = () => {
  const now = lines();
  now[2_990] = "const early = 1 // was another line";
  now.splice(100, 0, "const above = 1");
  return now.join("\n");
};

interface Frame {
  /** Of the rows in view by their text: where each starts on screen and its height, in pixels. */
  rows: Record<string, [top: number, height: number]>;
  coloured: number;
  /** Pixels of the box without a row, at its top and its bottom. */
  bare: number;
  /** How far the reader scrolled since the frame before. */
  by: number;
  selected: string;
  marks: string;
  focus: string;
  typed: string;
}

/** Looks at each frame once it is drawn, from now until all rows have their final colours; `step` scrolls by that much a frame, down and up again. */
const watch = (page: Page, { text, step = 0 }: { text?: string; step?: number }) => page.evaluate(({ text, step, path }) => new Promise<Frame[]>((done) => {
  const box = document.querySelector<HTMLElement>("[role=region]");
  const root = box?.querySelector("diffs-container")?.shadowRoot;
  if (!box || !root) throw new Error("no code is drawn");
  const frames: Frame[] = [];
  let by = 0;
  let after = 0;
  let ready = false;
  const look = () => {
    const { top, bottom } = box.getBoundingClientRect();
    const rows = [...root.querySelectorAll<HTMLElement>("[data-content] [data-line]")].map((el) => ({ el, at: el.getBoundingClientRect() })).filter(({ at }) => at.bottom > top && at.top < bottom);
    const input = document.querySelector("input");
    frames.push({
      rows: Object.fromEntries(rows.map(({ el, at }) => [el.textContent.length > 2 ? el.textContent : `${String(el.dataset.line)}}`, [at.top, at.height]])),
      coloured: rows.filter(({ el }) => el.querySelector("span[style*=color]")).length,
      bare: Math.max(0, (rows[0]?.at.top ?? bottom) - top, bottom - (rows.at(-1)?.at.bottom ?? top)),
      by, selected: String(getSelection()), typed: input?.value ?? "",
      marks: [...root.querySelectorAll<HTMLElement>("[data-content] [data-selected-line]")].map((el) => el.textContent).join("\n"),
      focus: document.activeElement?.ariaLabel ?? "",
    });
    by = 0;
    ready = !document.querySelector("[data-cf-loading]") && rows.every(({ el }) => el.querySelector("span[style*=color]"));
  };
  const drawn = new MessageChannel();
  drawn.port1.onmessage = look;
  const tick = () => {
    if (step) {
      const next = frames.length % 40 < 20 ? step : -step;
      box.scrollTop += next;
      by += next;
    }
    drawn.port2.postMessage(0);
    if (ready && ++after > 45) done(frames);
    else requestAnimationFrame(tick);
  };
  if (text !== undefined) (window as unknown as { pluginHost: { write: (path: string, text: string) => void } }).pluginHost.write(path, text);
  requestAnimationFrame(tick);
}), { text, step, path: PATH });

/** Selects from inside one row to inside another further down, as a drag does. */
const selectText = (page: Page) => page.evaluate(() => {
  const root = document.querySelector("diffs-container")?.shadowRoot;
  const inRow = (line: number) => document.createTreeWalker(root?.querySelector(`[data-content] [data-line="${String(line)}"]`) as Node, NodeFilter.SHOW_TEXT).nextNode() as Node;
  getSelection()?.setBaseAndExtent(inRow(2_993), 2, inRow(2_995), 3);
  return String(getSelection());
});

const values = (frames: Frame[], key: "selected" | "marks" | "focus" | "typed") => [...new Set(frames.map((f) => f[key]))];

/** Rows that went elsewhere on screen between two frames than the reader's own scroll took them, or changed their height. */
function moved(frames: Frame[]): string[] {
  return frames.slice(1).flatMap(({ rows, by }, i) => {
    const before = Object.entries(frames[i]?.rows ?? {});
    const stayed = before.filter(([text]) => rows[text]);
    // Several steps of a scroll between two looks may take all of them away.
    if (stayed.length === 0) return Math.abs(by) > 300 ? [] : [`frame ${String(i + 1)}: other rows`];
    return stayed.flatMap(([text, [top, height]]) => {
      const now = rows[text];
      return now?.[0] === top - by && now[1] === height ? [] : [`frame ${String(i + 1)}, ${text}: ${String([top - by, height])} → ${String(now)}`];
    });
  });
}

const row = (page: Page, line: number) => page.locator(`[data-content] [data-line="${String(line)}"]`);

/** Opens the file, still plain; returns what lets its colours come. */
async function open(page: Page, wrap: boolean): Promise<() => void> {
  await page.setViewportSize({ width: 520, height: 700 });
  await openPluginPage(page, "plugins/bundled/file-viewer/ui/index.html", "github-dark");
  const release = await holdColours(page);
  await writeFile(page, "/r/short.txt", "a");
  await writeFile(page, PATH, lines().join("\n"));
  if (wrap) {
    await showFile(page, { path: "/r/short.txt" });
    await page.getByRole("button", { name: "Wrap lines" }).click();
    await expect(page.getByRole("button", { name: "Wrap lines" })).toHaveAttribute("aria-pressed", "true");
  }
  await showFile(page, { path: PATH, line: 2_996, endLine: 2_997 });
  await expect(row(page, 2_996)).toBeInViewport();
  // Two lines high, or not.
  await expect.poll(() => row(page, 2_994).evaluate((el) => el.getBoundingClientRect().height > 19)).toBe(wrap);
  return release;
}
const coloured = (page: Page) => expect(page.locator("[data-cf-loading]")).toHaveCount(0);

for (const wrap of [false, true]) {
  const how = wrap ? "wrapped" : "long";

  test(`colours change nothing but colour: ${how} lines, at rest`, async ({ page }) => {
    const release = await open(page, wrap);
    await page.getByRole("region").focus();
    const selected = await selectText(page);
    expect(selected.split("\n").length).toBeGreaterThan(2);
    const watched = watch(page, {});
    release();
    const first = await watched;
    expect(first[0]?.coloured).toBe(0);
    expect([values(first, "selected"), values(first, "focus"), values(first, "marks").length, moved(first), Math.max(...first.map((f) => f.bare))]).toEqual([[selected], [PATH], 1, [], 0]);

    // A line goes in far above: the rows in view have other numbers then, and stay where they are.
    const all = await watch(page, { text: edited() });
    const now = all.findIndex((f) => Object.keys(f.rows).some((text) => text.includes("was another line")));
    const then = all.slice(now);
    expect([values(all, "selected"), values(all, "focus"), moved(all), Math.max(...all.map((f) => f.bare))]).toEqual([[selected], [PATH], [], 0]);
    // Only the line that changed waits for its colours.
    const inView = Object.keys(then[0]?.rows ?? {}).length;
    expect([then[0]?.coloured, then.at(-1)?.coloured]).toEqual([inView - 1, inView]);
  });

  test(`colours change nothing but colour: ${how} lines, in a fast scroll`, async ({ page }) => {
    const release = await open(page, wrap);
    for (const text of [undefined, edited()]) {
      const watched = watch(page, { text, step: 300 });
      release();
      const frames = await watched;
      // Where lines wrap, another text has to be measured first: one step of the scroll may stand still then, long before the colours.
      expect([moved(wrap && text !== undefined ? frames.slice(10) : frames), Math.max(...frames.map((f) => f.bare))]).toEqual([[], 0]);
    }
  });
}

test("the same pixels with and without colours, once these are all one", async ({ page }) => {
  const release = await open(page, false);
  await page.evaluate(() => {
    const sheet = document.querySelector("diffs-container")?.shadowRoot?.appendChild(document.createElement("style"));
    if (sheet) sheet.textContent = "[data-content] * { color: white !important; font-style: normal !important; }";
  });
  const shot = () => page.getByRole("region").screenshot();
  const plain = await shot();
  await expect(row(page, 2_993).locator("span[style*=color]")).toHaveCount(0);
  release();
  await coloured(page);
  await expect(row(page, 2_993).locator("span[style*=color]").first()).toBeAttached();
  expect((await shot()).equals(plain)).toBe(true);
});

test("a comment being typed stays as colours come", async ({ page }) => {
  (await open(page, false))();
  await coloured(page);
  await selectText(page);
  await page.getByRole("region").dispatchEvent("pointerdown");
  await page.getByRole("region").dispatchEvent("pointerup");
  const input = page.getByRole("textbox", { name: /Comment on lines/ });
  await input.fill("Why is thi");
  const frames = await watch(page, { text: edited() });
  expect(values(frames, "typed")).toEqual(["Why is thi"]);
  await input.pressSequentially("s?");
  await expect(input).toHaveValue("Why is this?");
  await expect(input).toHaveAccessibleName("Comment on lines 2994–2996");
});

test("a code block in a document changes nothing but colour either", async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 700 });
  await openPluginPage(page, "plugins/bundled/file-viewer/ui/index.html", "github-dark");
  const release = await holdColours(page);
  await writeFile(page, "/r/a.md", `# Long\n\n\`\`\`ts\n${lines().join("\n")}\n\`\`\`\n\nThe end.\n`);
  await showFile(page, { path: "/r/a.md" });
  await expect(page.locator("pre code")).toContainText("step8");
  const watched = page.evaluate(() => new Promise<{ early: boolean; looks: string[] }>((done) => {
    const code = document.querySelector("pre code") as HTMLElement;
    const has = () => !!code.querySelector("[class^=hljs-]");
    const texts = () => document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    const point = (at: number): [Node, number] => {
      const walk = texts();
      let left = at;
      for (let node = walk.nextNode() as Text; ; node = walk.nextNode() as Text) {
        if (left <= node.length) return [node, left];
        left -= node.length;
      }
    };
    scrollTo(0, 300);
    getSelection()?.setBaseAndExtent(...point(1_500), ...point(1_700));
    const early = !has();
    const looks = new Set<string>();
    let after = 0;
    const look = () => {
      const { top, height } = code.getBoundingClientRect();
      const at = getSelection()?.rangeCount ? getSelection()?.getRangeAt(0).getBoundingClientRect() : undefined;
      looks.add(JSON.stringify([top, height, code.scrollWidth, scrollY, String(getSelection()), at?.top.toFixed(1), at?.height.toFixed(1)]));
      if (has() && ++after > 20) done({ early, looks: [...looks] });
      else requestAnimationFrame(look);
    };
    look();
  }));
  release();
  const seen = await watched;
  expect(seen.early).toBe(true);
  expect(seen.looks).toHaveLength(1);
});
