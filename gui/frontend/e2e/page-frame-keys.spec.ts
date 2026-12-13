import { expect, test, type Frame, type Page } from "@playwright/test";
import { appPath, CF, invocations, mockPost, mockUrl, resetMock } from "./fixtures";

/**
 * The app's chords pressed in a page frame (docs/notes/page-frame-keys.md), what only a browser
 * shows: a click into a cross-origin frame focusing its pane, chords typed in the page reaching
 * the keymap (the palette, cmd+w, full screen and its Escape, a space switch from a thread's inline
 * page), and a page's forged chords changing nothing. Which messages the frame script sends is
 * src/lib/cfFrameScript.test.ts; which the app replays is src/keys/frameKeys.test.ts and
 * src/components/files/HtmlFrame.keys.test.tsx.
 */

type Tab = Record<string, unknown> & { id: string };
type Node = { t: "pane"; id: string; tabs: Tab[]; active: string } | { t: "split"; id: string; dir: "row" | "col"; kids: Node[]; sizes: number[] };

const PAGE = `<!doctype html><html><head><title>keys</title></head><body>
<p id="text">A page</p><input id="field">
</body></html>`;

const thread = (id: string): Tab => ({ id: `t-${id}`, kind: "thread", thread: id });
const html: Tab = { id: "t-html", kind: "file", params: { project: "repo-cf", base: CF, path: "docs/preview.html" }, title: "preview.html" };
const pane = (id: string, tabs: Tab[]): Node => ({ t: "pane", id, tabs, active: tabs[0]?.id ?? "" });
const row = (kids: Node[]): Node => ({ t: "split", id: "s-r", dir: "row", kids, sizes: kids.map(() => 1 / kids.length) });

async function seed(spaces: { id: string; root: Node | null; focus: string }[]): Promise<void> {
  const state = { v: 1, spaces: spaces.map((s) => ({ name: s.id, mru: [], ...s })), current_space: spaces[0]?.id ?? "", default_space: spaces[0]?.id ?? "" };
  const res = await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) });
  expect(res.ok).toBe(true);
}

async function openShell(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${appPath}&shell=1`);
  await expect(page.getByTestId("shell-grid")).toBeVisible();
}

const paneEl = (page: Page, id: string) => page.locator(`[data-testid="shell-pane"][data-pane-id="${id}"]`);
const doc = (page: Page) => page.frameLocator('[data-testid="file-html-frame"]');

/** The File tab's page frame, for a script of the page's own. */
async function pageFrame(page: Page): Promise<Frame> {
  await expect(doc(page).locator("#text")).toBeVisible();
  const f = page.frames().find((x) => x.url().includes("preview.html"));
  if (!f) throw new Error("no page frame");
  return f;
}

/** s-1's thread beside the page's File tab, the thread focused. */
async function openBeside(page: Page): Promise<void> {
  await mockPost(`fs/write?path=${encodeURIComponent(`${CF}/docs/preview.html`)}&text=${encodeURIComponent(PAGE)}`);
  await seed([{ id: "sp-main", root: row([pane("p-1", [thread("s-1")]), pane("p-2", [html])]), focus: "p-1" }]);
  await openShell(page);
  await expect(paneEl(page, "p-1")).toHaveAttribute("data-focused", "true");
}

test.beforeEach(async () => {
  await resetMock();
});

// One frame chord per test: the app takes at most one per CHORD_GAP_MS from a page (HtmlFrame.keys.test.tsx).
test("a click in a page focuses its pane, and cmd+k typed there opens the palette", async ({ page }) => {
  await openBeside(page);
  await doc(page).locator("#text").click();
  await expect(paneEl(page, "p-2")).toHaveAttribute("data-focused", "true");
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("palette")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("palette")).toHaveCount(0);
});

test("typing in a page stays there, and cmd+w closes the page's tab", async ({ page }) => {
  await openBeside(page);
  await doc(page).locator("#field").click();
  await page.keyboard.type("hi");
  await expect(doc(page).locator("#field")).toHaveValue("hi");
  await page.keyboard.press("Meta+w");
  await expect(page.getByTestId("file-html-frame")).toHaveCount(0);
  await expect(page.getByTestId("shell-pane")).toHaveCount(1);
});

test("Escape in a page leaves full screen", async ({ page }) => {
  await openBeside(page);
  await paneEl(page, "p-2").getByRole("button", { name: "Full screen" }).click();
  await expect(page.getByTestId("shell-pane")).toHaveCount(1);
  await doc(page).locator("#text").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("shell-pane")).toHaveCount(2);
});

test("a space switch from a thread's inline page", async ({ page }) => {
  await mockPost("thread?state=html-scroll");
  await seed([
    { id: "sp-main", root: pane("p-1", [thread("s-r1")]), focus: "p-1" },
    { id: "sp-two", root: pane("p-9", [thread("s-2")]), focus: "p-9" },
  ]);
  await openShell(page);
  await page.getByTestId("thread-html-row").click();
  const card = page.getByTestId("thread-html-lightbox");
  await expect(card.getByTestId("thread-html-lightbox-frame")).toHaveAttribute("data-shown", "true");
  await card.frameLocator('[data-testid="thread-html-lightbox-frame"]').locator("#tall").click();
  await page.keyboard.press("Control+Meta+2");
  await expect(paneEl(page, "p-9")).toBeVisible();
  await expect(paneEl(page, "p-1")).toHaveCount(0);
});

test("a page's own forged chords change nothing: none while the user is elsewhere, none the page may not run", async ({ page }) => {
  await openBeside(page);
  const f = await pageFrame(page);
  const forge = (key: string, code: string, shift: boolean) =>
    f.evaluate(([k, c, s]) => {
      window.parent.postMessage({ type: "cf:chord", key: k, code: c, meta: true, ctrl: false, alt: false, shift: s }, "*");
    }, [key, code, shift] as const);

  // The user is in the thread: cmd+w from the page closes nothing.
  await forge("w", "KeyW", false);
  // The user is in the page: cmd+shift+a (archive) runs nothing.
  await doc(page).locator("#text").click();
  await expect(paneEl(page, "p-2")).toHaveAttribute("data-focused", "true");
  await forge("a", "KeyA", true);
  // Then a real cmd+b from the page, after both in the frame's order: the sidebar folds.
  const sidebar = page.getByTestId("thread-list");
  await expect(sidebar).toBeVisible();
  await page.keyboard.press("Meta+b");
  await expect(sidebar).toHaveCount(0);
  await expect(page.getByTestId("file-html-frame")).toHaveCount(1);
  expect((await invocations()).filter((i) => i.name === "thread.archive" || i.name === "tab.close")).toEqual([]);
});
