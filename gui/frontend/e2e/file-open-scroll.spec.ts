import { expect, test, type Page } from "@playwright/test";
import { CF, openApp, originalFileViews, resetMock } from "./fixtures";
import { openThread } from "./shell";

/**
 * Where a long file (the library's virtualizer) opens. Each test is a fresh page, so the JSON
 * grammar is not loaded yet: the file's first render waits for the highlighter, the case that
 * opened it at its end. docs/huge.json is the mock's 1.1 MB fixture over the 1 MiB read cap, so
 * it shows as source under the "Showing the first 1 MiB" notice. Every check polls until the rows
 * are drawn: nothing is timed.
 */

const file = (page: Page) => page.getByTestId("file-tab");

async function openHuge(page: Page, line?: number): Promise<void> {
  await openApp(page);
  await openThread(page, "s-1");
  const target = JSON.stringify({ project: "repo-cf", base: CF, path: "docs/huge.json", ...(line ? { line } : {}) });
  await page.evaluate(`__cfModule("/src/stores/filePanel.ts").then((m) => m.openFileInPanel("current", ${target}))`);
  await expect(file(page).getByTestId("file-truncated")).toBeVisible();
  await expect(file(page).getByTestId("file-code")).toHaveAttribute("data-virtual", "");
}

/** The first line on screen, where `at`'s row starts (a fraction of the scroller's height), and scrollTop; nulls before rows are drawn. */
async function view(page: Page, at?: number): Promise<{ first: number | null; at: number | null; top: number }> {
  return file(page)
    .getByTestId("file-code")
    .evaluate((box, at) => {
      const sc = box.firstElementChild as HTMLElement;
      const s = sc.getBoundingClientRect();
      const rows = [...(sc.querySelector("diffs-container")?.shadowRoot?.querySelectorAll<HTMLElement>("[data-line]:not([data-column-number])") ?? [])].map((r) => ({ n: Number(r.dataset.line), r: r.getBoundingClientRect() }));
      const shown = rows.filter(({ r }) => r.height > 0 && r.bottom > s.top + 1 && r.top < s.bottom - 1);
      const target = rows.find((r) => r.n === at && r.r.height > 0);
      return {
        first: shown.length ? Math.min(...shown.map((x) => x.n)) : null,
        at: target ? Math.round(((target.r.top - s.top) / s.height) * 100) / 100 : null,
        top: sc.scrollTop,
      };
    }, at);
}

test.beforeEach(async () => {
  await resetMock();
  await originalFileViews();
});

test("a long file opened with no line opens at its top, and a Refresh keeps the reader's place", async ({ page }) => {
  await openHuge(page);
  await expect.poll(async () => (await view(page)).first).toBe(1);
  expect((await view(page)).top).toBe(0);

  await file(page)
    .getByTestId("file-code")
    .evaluate((box) => {
      (box.firstElementChild as HTMLElement).scrollTop = 400_000;
    });
  await expect.poll(async () => (await view(page)).first).toBeGreaterThan(1000);
  const before = (await view(page)).first;
  await file(page).getByTestId("file-refresh").click();
  await expect.poll(async () => (await view(page)).first).toBe(before);
});

test("a long file opened at a line far down opens with that line a third down", async ({ page }) => {
  await openHuge(page, 30_000);
  await expect.poll(async () => (await view(page, 30_000)).at).toBeGreaterThan(0.2);
  expect((await view(page, 30_000)).at).toBeLessThan(0.45);
});

test("a long file shows its text first, draws while its colours come, and keeps the text selected meanwhile", async ({ page }) => {
  await openApp(page);
  await openThread(page, "s-1");
  // In the page, frame by frame: the rows as first drawn, some of one selected, and the frames drawn until they have colours.
  const seen = page.evaluate(async () => {
    const root = () => document.querySelector('[data-testid="file-code"] diffs-container')?.shadowRoot;
    const coloured = () => !!root()?.querySelector('[data-content] [data-line] span[style*="color"]');
    const frame = () => new Promise(requestAnimationFrame);
    // The library draws the first rows more than once: wait for a frame that leaves them alone.
    let row: Element | null | undefined;
    while (!row || row !== root()?.querySelector("[data-content] [data-line]")) {
      row = root()?.querySelector("[data-content] [data-line]");
      await frame();
    }
    const plain = !coloured();
    let text: Text;
    // Selected once the browser has said so. Until then the library may draw the first rows
    // again, which takes the selection with it before anything can know of it.
    do {
      const texts = document.createTreeWalker(root()?.querySelector("[data-content]") as Node, NodeFilter.SHOW_TEXT);
      text = texts.nextNode() as Text;
      while (text.data.trim().length < 6) text = texts.nextNode() as Text;
      const from = text.data.search(/\S/);
      const told = new Promise((done) => { document.addEventListener("selectionchange", done, { once: true }); });
      getSelection()?.setBaseAndExtent(text, from + 1, text, from + 5);
      await told;
    } while (!text.isConnected && !coloured());
    const selected = String(getSelection());
    let frames = 0;
    for (; !coloured(); frames++) await frame();
    await frame();
    return { plain, frames, selected, kept: String(getSelection()), replaced: !text.isConnected };
  });
  const target = JSON.stringify({ project: "repo-cf", base: CF, path: "docs/huge.json" });
  await page.evaluate(`__cfModule("/src/stores/filePanel.ts").then((m) => m.openFileInPanel("current", ${target}))`);
  const { plain, frames, selected, kept, replaced } = await seen;
  expect({ plain, replaced }).toEqual({ plain: true, replaced: true });
  expect(frames).toBeGreaterThan(3);
  expect(selected).toHaveLength(4);
  expect(kept).toBe(selected);
});
