import { expect, test, type Page } from "@playwright/test";
import { openPluginPage, setPluginTarget, setPluginTheme } from "./pluginPage";

/** `Code` and `Markdown` from `@cf/view` in a plugin page, on the example that shows it (plugins/examples/reader). */

const READER = "plugins/examples/reader/ui/index.html";
const row = (page: Page, line: number) => page.locator(`[data-content] [data-line="${String(line)}"]`);
const tab = (page: Page, name: string) => page.getByRole("tab", { name }).click();
const box = (page: Page) => page.getByRole("region");

/** The line at the top of the box and where its row starts. */
const top = (page: Page) => box(page).evaluate((root) => {
  const at = root.getBoundingClientRect().top;
  const rows = [...(root.querySelector("diffs-container")?.shadowRoot?.querySelectorAll<HTMLElement>("[data-content] [data-line]") ?? [])];
  const first = rows.find((r) => r.getBoundingClientRect().bottom > at + 1);
  return first ? { line: Number(first.dataset.line), offset: Math.round(first.getBoundingClientRect().top - at) } : null;
});

/** Scrolls a line to the top of the box, less its first few pixels, and waits for the rows there. */
async function scrollTo(page: Page, line: number) {
  await expect.poll(() => top(page)).toBeTruthy();
  const now = await top(page);
  if (!now) throw new Error("no line is drawn");
  await box(page).evaluate((root, by) => { root.scrollTop += by; }, (line - now.line) * 19 + now.offset + 5);
  await expect.poll(() => top(page)).toEqual({ line, offset: -5 });
}

/** The place is kept a moment after the box rests. */
const kept = (page: Page, file: string) => page.evaluate((name) => {
  const { draft } = (window as unknown as { pluginHost: { draft: { "cf.code"?: Record<string, { line: number }> } | null } }).pluginHost;
  return draft?.["cf.code"]?.[name]?.line;
}, file);

test.beforeEach(async ({ page }) => { await openPluginPage(page, READER, "github-dark"); });

test("a file of 30,000 lines draws only the rows in view", async ({ page }) => {
  await tab(page, "events.ts");
  await expect(row(page, 1)).toContainText("onEvent1");
  await scrollTo(page, 20_000);
  await expect(row(page, 20_000).locator("span[style]").first()).toBeAttached();
  expect(await page.locator("[data-content] [data-line]").count()).toBeLessThan(400);
  // To its end, which has to be where the rows end.
  await box(page).evaluate((root) => { root.scrollTop = root.scrollHeight; });
  await expect(row(page, 30_000)).toBeInViewport();
});

test("each file keeps its place across another file and a reload", async ({ page }) => {
  await tab(page, "events.ts");
  await scrollTo(page, 12_345);
  await tab(page, "queue.ts");
  await expect(row(page, 1)).toContainText("EventEmitter");
  expect((await top(page))?.line).toBe(1);
  await tab(page, "events.ts");
  await expect.poll(() => top(page)).toEqual({ line: 12_345, offset: -5 });
  await scrollTo(page, 2_000);
  await expect.poll(() => kept(page, "log/events.ts")).toBe(2_000);
  await page.reload();
  await expect.poll(() => top(page)).toEqual({ line: 2_000, offset: -5 });
});

test("the last scroll before another target is kept for the old one", async ({ page }) => {
  await tab(page, "events.ts");
  await scrollTo(page, 12_345);
  await expect.poll(() => kept(page, "log/events.ts")).toBe(12_345);
  const saves = () => page.evaluate(() => (window as unknown as { pluginHost: { sent: { type: string; instance: string; state: { "cf.code"?: Record<string, { line: number }> } }[] } }).pluginHost.sent
    .filter((m) => m.type === "cf:view:draft").map((m) => [m.instance, m.state["cf.code"]?.["log/events.ts"]?.line]));
  // The box has not come to rest, so this place is not saved yet.
  await scrollTo(page, 12_445);
  await setPluginTarget(page, "other");
  await expect.poll(async () => (await saves()).filter(([instance]) => instance === "page").at(-1)).toEqual(["page", 12_445]);
  expect((await saves()).filter(([instance, line]) => instance === "other" && line !== 1)).toEqual([]);
});

test("the line in view stays when lines go in above it, and when the box gets narrower", async ({ page }) => {
  await tab(page, "events.ts");
  await page.getByRole("button", { name: "Wrap" }).click();
  await scrollTo(page, 9_000);
  const text = await row(page, 9_002).textContent();
  expect(text?.trim()).toBeTruthy();
  await page.getByRole("button", { name: "Edit" }).click();
  await expect.poll(() => top(page)).toEqual({ line: 9_001, offset: -5 });
  expect(await row(page, 9_003).textContent()).toBe(text);
  await page.setViewportSize({ width: 320, height: 700 });
  // Rows above it take more of the box's lines now.
  await expect.poll(() => row(page, 9_004).evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(19);
  await expect.poll(() => top(page)).toEqual({ line: 9_001, offset: -5 });
});

test("a link to lines marks them and scrolls there, the second time too", async ({ page }) => {
  const link = page.getByRole("link", { name: "its events" });
  const place = () => row(page, 15_000).evaluate((el) => {
    const root = document.querySelector("[role=region]")?.getBoundingClientRect();
    return root ? Math.round(((el.getBoundingClientRect().top - root.top) / root.height) * 100) : 0;
  });
  await link.click();
  await expect.poll(place).toBe(33);
  await expect(row(page, 15_000)).toHaveAttribute("data-selected-line", /.*/);
  // Marked by the page, so not something the reader selected.
  await expect(page.getByRole("button", { name: "Copy file" })).toBeVisible();
  // A click on its number makes it the reader's, and another takes that away.
  const number = page.locator('[data-column-number="15000"]');
  await number.click();
  await expect(page.getByRole("status")).toHaveText(/^Line 15,?000$/);
  await number.click();
  await expect(page.getByRole("button", { name: "Copy file" })).toBeVisible();
  await expect(row(page, 15_000)).toHaveAttribute("data-selected-line", /.*/);
  await box(page).hover();
  await page.mouse.wheel(0, 4000);
  await expect(row(page, 15_000)).not.toBeInViewport();
  await tab(page, "README");
  await link.click();
  await expect.poll(place).toBe(33);
});

test("the theme changes under the page, dark to dark and dark to light", async ({ page }) => {
  await tab(page, "queue.ts");
  const keyword = row(page, 1).locator("span[style]", { hasText: "import" }).first();
  const colours = async () => [await keyword.evaluate((el) => getComputedStyle(el).color), await row(page, 1).evaluate((el) => getComputedStyle(el).backgroundColor)];
  const slots = (id: string) => page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.cssText = "color:var(--syn-kw);background-color:var(--cf-surface)";
    const { color, backgroundColor } = getComputedStyle(probe);
    probe.remove();
    return [color, backgroundColor];
  }).then((value) => ({ id, value }));
  const seen: string[][] = [];
  for (const id of ["github-dark", "nord", "github-light"]) {
    await setPluginTheme(page, id);
    const { value } = await slots(id);
    await expect.poll(colours).toEqual(value);
    seen.push(value);
  }
  expect(new Set(seen.map(String)).size).toBe(3);
  expect(await row(page, 1).evaluate((el) => getComputedStyle(el).colorScheme)).toBe("light");
});

test("lines are selected by their text or their numbers", async ({ page }) => {
  await tab(page, "queue.ts");
  const status = page.getByRole("status");
  await expect(row(page, 5).locator("span[style]").first()).toBeVisible();
  const at = async (line: number) => {
    const rect = await row(page, line).boundingBox();
    if (!rect) throw new Error(`line ${String(line)} is not drawn`);
    return { x: rect.x + 60, y: rect.y + 9 };
  };
  const from = await at(5);
  const to = await at(8);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  await expect(status).toHaveText("Lines 5–8");
  // Pressing what acts on the lines keeps them.
  await page.getByRole("button", { name: "Copy lines" }).click();
  await expect(status).toHaveText("Copied");
  expect(await page.evaluate(() => (window as unknown as { pluginHost: { copied: string } }).pluginHost.copied)).toMatch(/^ {2}run: .*\n(.*\n){2}.*$/);
  await page.locator('[data-column-number="12"]').click();
  await expect(status).toHaveText("Line 12");
  await page.locator('[data-column-number="15"]').click({ modifiers: ["Shift"] });
  await expect(status).toHaveText("Lines 12–15");
});

test("a document's code has the theme's colours, its own Copy, the app's font, and a highlighter loaded once", async ({ page }) => {
  const keyword = page.locator(".cf-markdown pre .hljs-keyword", { hasText: "const" });
  const colours = async () => [
    await keyword.evaluate((el) => getComputedStyle(el).color),
    await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = "var(--syn-kw)";
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    }),
  ];
  const [dark, slot] = await colours();
  expect(dark).toBe(slot);
  const loaded = await page.evaluate(() => performance.getEntriesByType("resource").map((r) => r.name));
  expect(loaded).toEqual([...new Set(loaded)]);
  // The app's code font comes from the library, the weight that is drawn and no other.
  const fonts = () => page.evaluate(() => [...document.fonts].map((f) => [f.weight, f.status]));
  await expect.poll(fonts).toEqual([["400", "loaded"], ["700", "unloaded"]]);
  expect(await keyword.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"?JetBrainsMono Nerd Font Mono/);
  await setPluginTheme(page, "github-light");
  await expect.poll(async () => (await colours())[0]).not.toBe(dark);
  const [light, lightSlot] = await colours();
  expect(light).toBe(lightSlot);

  await page.getByRole("button", { name: "Copy code" }).first().click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { pluginHost: { copied: string } }).pluginHost.copied)).toBe("npm install --save job-queue # needs Node 22");
});
