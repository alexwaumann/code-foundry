import { expect, test, type Page } from "@playwright/test";
import { openPluginPage } from "./pluginPage";

/**
 * `Code` with `edit` in a page: the app's editor, on e2e/pages/code. What only a browser shows:
 * typing, the colours of a typed line, the Edit menu's undo, the place kept as the editor comes and goes, and the document
 * kept for a Code drawn again.
 */

interface CodePageWindow {
  codePage: { show: (props: object) => void; focus: (line?: number) => void; changes: string[]; given: number; gone: number };
}

const LINES = Array.from({ length: 400 }, (_, i) => `export const step${String(i + 1)} = (input: number) => input + ${String(i + 1)};`);
const TEXT = `${LINES.join("\n")}\n`;

const show = (page: Page, props: Record<string, unknown>) => page.evaluate((next) => { (window as unknown as CodePageWindow).codePage.show(next); }, props);
const told = (page: Page) => page.evaluate(() => (window as unknown as CodePageWindow).codePage);
const box = (page: Page) => page.getByRole("region");
const row = (page: Page, line: number) => page.locator(`[data-content] [data-line="${String(line)}"]`);
/** What the editor has now: the last change it told of. */
const lastChange = async (page: Page) => (await told(page)).changes.at(-1);
/**
 * The Edit menu's Undo and Redo, as they reach the field with the keyboard in a page's web view:
 * an input event, with no key. WebKit sends one only once it has something of its own to undo,
 * which a browser's execCommand does not give here, so it is sent as the window's would be.
 */
const menu = (page: Page, command: "undo" | "redo") => page.evaluate((c) => {
  const field = document.querySelector("diffs-container")?.shadowRoot?.querySelector("[contenteditable]");
  field?.dispatchEvent(new InputEvent("beforeinput", { inputType: c === "undo" ? "historyUndo" : "historyRedo", bubbles: true, composed: true, cancelable: true }));
}, command);

/** The line at the top of the box and where its row starts. */
const top = (page: Page) => box(page).evaluate((root) => {
  const at = root.getBoundingClientRect().top;
  const rows = [...(root.querySelector("diffs-container")?.shadowRoot?.querySelectorAll<HTMLElement>("[data-content] [data-line]") ?? [])];
  const first = rows.find((r) => r.getBoundingClientRect().bottom > at + 1);
  return first ? { line: Number(first.dataset.line), offset: Math.round(first.getBoundingClientRect().top - at) } : null;
});

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 640 });
  await openPluginPage(page, "gui/frontend/e2e/pages/code/index.html", "github-dark");
  await page.waitForFunction(() => "codePage" in window);
  await show(page, { text: TEXT });
  await expect(row(page, 1)).toContainText("step1");
});

test("turns into the editor in place, takes what is typed and gives it, and leaves the document to the user", async ({ page }) => {
  await box(page).evaluate((root) => { root.scrollTop = 100 * 19; });
  await expect.poll(async () => (await top(page))?.line).toBeGreaterThan(90);
  const at = await top(page);
  await show(page, { edit: 0 });
  await expect.poll(async () => (await told(page)).given).toBe(1);
  expect(await top(page)).toEqual(at);
  await page.evaluate(() => { (window as unknown as CodePageWindow).codePage.focus(102); });
  await page.keyboard.type(" // typed");
  await expect.poll(() => lastChange(page)).toContain("input + 102; // typed\n");
  // A new text is not the document's while the revision stays.
  await show(page, { text: "something else\n" });
  await expect(row(page, 102)).toContainText("// typed");
});

test("colours the code it edits as the theme does, a line typed in too", async ({ page }) => {
  const keyword = (line: number) => row(page, line).evaluate((el) => {
    const word = [...el.querySelectorAll("span")].find((span) => span.textContent === "export");
    return word ? getComputedStyle(word).color : null;
  });
  await expect.poll(() => keyword(1)).toEqual(expect.stringMatching(/^rgb\(/));
  const read = await keyword(1);
  await show(page, { edit: 0 });
  await expect.poll(async () => (await told(page)).given).toBe(1);
  await page.evaluate(() => { (window as unknown as CodePageWindow).codePage.focus(1); });
  await page.keyboard.type(" // typed");
  await expect(row(page, 1)).toContainText("// typed");
  // The editor highlights the lines again, the one typed in again as it changes.
  await expect.poll(() => keyword(1)).toBe(read);
  expect(await keyword(2)).toBe(read);
});

test("undoes and redoes from the Edit menu", async ({ page }) => {
  await show(page, { edit: 0 });
  await expect.poll(async () => (await told(page)).given).toBe(1);
  await page.evaluate(() => { (window as unknown as CodePageWindow).codePage.focus(1); });
  await page.keyboard.type("X");
  await expect(row(page, 1)).toContainText("input + 1;X");
  await menu(page, "undo");
  await expect(row(page, 1)).not.toContainText("X");
  expect(await lastChange(page)).toBe(TEXT);
  await menu(page, "redo");
  await expect(row(page, 1)).toContainText("input + 1;X");
});

test("starts over at another revision, without the undo history, and goes on with the document when drawn again", async ({ page }) => {
  await show(page, { edit: 0 });
  await expect.poll(async () => (await told(page)).given).toBe(1);
  await page.evaluate(() => { (window as unknown as CodePageWindow).codePage.focus(1); });
  await page.keyboard.type("A");
  await show(page, { hidden: true });
  await expect.poll(async () => (await told(page)).gone).toBe(1);
  await show(page, { hidden: false });
  await expect(row(page, 1)).toContainText("input + 1;A");
  await page.evaluate(() => { (window as unknown as CodePageWindow).codePage.focus(1); });
  await menu(page, "undo");
  await expect(row(page, 1)).not.toContainText(";A");
  await menu(page, "redo");
  await show(page, { edit: 1, text: "fresh\n" });
  await expect(row(page, 1)).toHaveText("fresh");
  await page.evaluate(() => { (window as unknown as CodePageWindow).codePage.focus(1); });
  await menu(page, "undo");
  await expect(row(page, 1)).toHaveText("fresh");
});
