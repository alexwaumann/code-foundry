import { expect, test, type Page } from "@playwright/test";
import { CF, mockPost, openApp, resetMock, row, SHOWN_PAGE, threadPrompt } from "./fixtures";
import { nativePages } from "./page-port";
import { keyboardPane, paneWith } from "./shell-surfaces";

/**
 * The finder's Text mode (file.goto --text, cmd+shift+P) for what only the whole app shows: the
 * chord through the keymap from a thread's prompt, the dialog widening on Tab, the preview
 * scrolled to the selected match painted solid with the Custom Highlight API inside
 * @pierre/diffs' shadow root, and Enter landing in the File tab's page at the line with its find
 * bar on the query (the keyboard in the panel). Rows, streaming, toggles, errors, selection and the actions'
 * args are src/components/palette/TextFinder.test.tsx's and src/lib/textSearch.test.ts's.
 */

const palette = (page: Page) => page.getByTestId("palette");

/** 120 lines; the needle on line 80 (and line 3), far from the top, so the preview has to scroll to it. */
const APP_TS = Array.from({ length: 120 }, (_, i) => {
  const n = i + 1;
  if (n === 3) return 'import { renderComposer } from "./composer";';
  if (n === 80) return "export function mount(root: Element): void { renderComposer(root, { compact: true }); }";
  return `// line ${String(n)}: keep the layout stable`;
}).join("\n");

test.beforeEach(async () => {
  await resetMock();
  await mockPost(`files?project=repo-cf&${["README.md", "src/app.ts", "docs/notes/x.md"].map((f) => `path=${encodeURIComponent(f)}`).join("&")}`);
  // On the mock's disk, so ReadFile (the preview, the File tab) and SearchText read the same text.
  await mockPost(`fs/write?path=${encodeURIComponent(`${CF}/src/app.ts`)}&text=${encodeURIComponent(APP_TS)}`);
});

/** The palette dialog's width in CSS px. */
const dialogWidth = (page: Page) => page.locator('[data-region="palette"]').evaluate((el) => el.getBoundingClientRect().width);

/** The text of the preview's solid match, and where its middle sits in the scroll box (0 top, 1 bottom); null when nothing is painted. */
function currentMatch(page: Page): Promise<{ text: string; at: number } | null> {
  return page.evaluate(() => {
    const reg = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
    const r = [...(reg.get("cf-text-search-current") ?? [])][0];
    const box = document.querySelector('[data-testid="text-preview-code"] [data-testid="file-code"]');
    if (!r || !box) return null;
    const scroller = box.hasAttribute("data-virtual") ? (box.firstElementChild ?? box) : box;
    const b = scroller.getBoundingClientRect();
    const m = r.getBoundingClientRect();
    return { text: r.toString(), at: (m.top + m.height / 2 - b.top) / b.height };
  });
}

test("cmd+shift+p opens Text mode wide; Tab narrows to Files; the preview centres the painted match; Enter lands in the File tab at the line with the find bar", async ({ page }) => {
  await nativePages(page);
  await openApp(page);
  await row(page, "s:s-1").click();
  await expect(threadPrompt(page)).toBeFocused();

  await page.keyboard.press("Meta+Shift+p");
  await expect(palette(page)).toHaveAttribute("data-mode", "text");
  await expect(page.getByTestId("finder-input")).toBeFocused();
  const wide = await dialogWidth(page);
  await page.keyboard.press("Tab");
  await expect(palette(page)).toHaveAttribute("data-mode", "files");
  expect(await dialogWidth(page)).toBeLessThan(wide - 200);
  await page.keyboard.press("Tab");
  await expect(palette(page)).toHaveAttribute("data-mode", "text");
  expect(await dialogWidth(page)).toBe(wide);

  await page.keyboard.type("renderComposer");
  const selected = palette(page).locator('[data-testid="text-row"][data-selected]');
  await expect(selected).toHaveAttribute("data-line", "3");
  await page.keyboard.press("ArrowDown");
  await expect(selected).toHaveAttribute("data-line", "80");
  await expect(page.getByTestId("text-preview-code")).toHaveAttribute("data-line", "80");
  await expect.poll(() => currentMatch(page).then((c) => c?.text ?? null)).toBe("renderComposer");
  const at = (await currentMatch(page))?.at ?? -1;
  expect(at).toBeGreaterThan(0.3);
  expect(at).toBeLessThan(0.7);

  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  const filePane = paneWith(page, "file");
  await expect(filePane.locator('[data-testid="shell-tab"][data-kind="file"]')).toHaveAttribute("data-active", "true");
  await expect(page.getByTestId("page-find-input")).toBeFocused();
  await expect(page.getByTestId("page-find-input")).toHaveValue("renderComposer");
  // The page makes the first match from the top of what it shows current: line 80's, where it opened.
  await expect(page.getByTestId("page-find-count")).toHaveText("2 of 2");
  await expect(page.frameLocator(SHOWN_PAGE).locator('[data-content] [data-line="80"]')).toBeInViewport();
  const paneId = String(await filePane.getAttribute("data-pane-id"));
  await expect.poll(() => keyboardPane(page)).toBe(paneId);
  // The preview's paint went with the dialog.
  expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has("cf-text-search-current"))).toBe(false);
});
