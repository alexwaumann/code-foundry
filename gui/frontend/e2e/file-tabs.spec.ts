import { expect, test, type Page } from "@playwright/test";
import { CF, openApp, openThreadChanges, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openThread } from "./shell";
import { paneWith } from "./shell-surfaces";

/**
 * An HTML file in a File tab shown Rendered, which is the app's own page, against the mock daemon's
 * files (mock/files.ts), opened beside a thread's Diff tab, for what only a browser shows: the
 * sandbox's interactive page and what WebKit's opaque frame lets it do. What the File Viewer draws
 * is bundled-file-viewer*.spec.ts's; which tab goes to which body is src/components/files/FileView.test.tsx's.
 */

/** The pane of the thread's linked tabs, beside its own. */
const panel = (page: Page) => paneWith(page, "diff");
const file = (page: Page) => page.getByTestId("file-tab");

/** Opens a thread's tab and its own Diff tab, linked to it (the card's Changes row). */
async function worktreeTab(page: Page, threadId: string): Promise<void> {
  await openThread(page, threadId);
  await openThreadChanges(page);
  await expect(panel(page).locator(`[data-testid="shell-tab"][data-kind="diff"]`)).toHaveCount(1);
}

/**
 * Opens a File tab linked to the current thread the way path chips do (stores/filePanel.ts):
 * beside its diff, shown. A chip is in the conversation, so the thread's pane has the focus.
 */
async function openFile(page: Page, path: string): Promise<void> {
  await page.locator('[data-testid="shell-tab"][data-kind="thread"] [role="tab"]').click();
  const target = JSON.stringify({ project: "repo-cf", base: CF, path });
  await page.evaluate(`__cfModule("/src/stores/filePanel.ts").then((m) => m.openFileInPanel("current", ${target}))`);
}

test.beforeEach(async () => {
  await resetMock();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

test("the HTML sandbox runs its page", async ({ page }) => {
  await openApp(page);
  await worktreeTab(page, "s-1");

  await openFile(page, "docs/preview.html");
  await expect(file(page)).toHaveAttribute("data-mode", "rendered");
  // Served by the daemon at a granted URL (with the frame's nonce).
  await expect(file(page).getByTestId("file-html-frame")).toHaveAttribute("src", /^http:\/\/[0-9a-f]{32}\.localhost:\d+\/docs\/preview\.html\?cf-nonce=[0-9a-f]{32}$/);
  // The page is interactive: its script ran, a relative image loaded, a button's handler fires,
  // and an in-page anchor stays in the page (a srcdoc frame navigated into the app's blank shell).
  const inner = page.frameLocator('[data-testid="file-html-frame"]');
  await expect(inner.locator("#title")).toHaveText("script ran");
  await expect(inner.locator("#local")).toHaveJSProperty("naturalWidth", 2);
  await inner.locator("#count").click();
  await inner.locator("#count").click();
  await expect(inner.locator("#count")).toHaveText("2 clicks");
  await inner.locator("#anchor").click();
  await expect(inner.locator("#count")).toHaveText("2 clicks");
  // A relative link to a sibling file loads it from the same grant.
  await inner.locator("#sibling").click();
  await expect(inner.locator("img")).toHaveJSProperty("naturalWidth", 2);
  await expect(inner.locator("#count")).toHaveCount(0);
});

// What only WebKit's opaque frame shows: the page's own empty hash, though the frame carries its
// nonce, and storage that works in memory, said on the strip.
test("an HTML page in a File tab sees its own hash and keeps storage in memory, told on its strip", async ({ page }) => {
  await openApp(page);
  await worktreeTab(page, "s-1");
  await openFile(page, "docs/preview.html");
  const body = page.frameLocator('[data-testid="file-html-frame"]').locator("body");
  await expect(page.frameLocator('[data-testid="file-html-frame"]').locator("#title")).toHaveText("script ran");
  expect(await body.evaluate(() => [location.hash, self.origin])).toEqual(["", "null"]);
  const kept = await body.evaluate(() => {
    localStorage.setItem("todos", "[1]");
    localStorage.n = "2";
    return [localStorage.getItem("todos"), localStorage.getItem("n"), "serviceWorker" in navigator];
  });
  expect(kept).toEqual(["[1]", "2", false]);
  await expect(file(page).getByTestId("file-html-footer").getByTestId("page-errors")).toHaveText("1");
});
