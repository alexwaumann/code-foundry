import { expect, test, type Page } from "@playwright/test";
import { CF, openApp, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openThread } from "./shell";

/**
 * A page no thread owns, in a real frame through the real /cf/v1/bridge.js: untrusted, it runs
 * in the sandbox and every call is refused; trusted once, it has the whole bridge without a
 * thread (storage kept by the daemon per file, a live source) and nothing else is asked; Stop
 * trusting takes it away. Which command each runs and the footer's states are
 * src/components/files/PageTrust.test.tsx's and HtmlPreview.trust.test.tsx's.
 */

/** mock/files.ts BOARD_PAGE: under home, in no project and no thread's pages directory. */
const BOARD = "/Users/dev/notes/board.html";
const inner = (page: Page) => page.frameLocator('[data-testid="file-html-frame"]');
const body = (page: Page) => inner(page).locator("body");

/** A File tab on the board, linked to thread s-1 (as a path chip opens one): s-1 does not own it. */
async function openBoard(page: Page): Promise<void> {
  await openApp(page);
  await openThread(page, "s-1");
  const target = JSON.stringify({ project: "repo-cf", base: CF, path: BOARD });
  await page.evaluate(`__cfModule("/src/stores/filePanel.ts").then((m) => m.openFileInPanel("current", ${target}))`);
  await expect(page.getByTestId("file-html-frame")).toBeVisible();
}

/** What the daemon keeps for the page (PageService.PageStorage), or the error's message. */
const stored = (page: Page) => page.evaluate(`__cfModule("/src/api/page.ts").then((m) => m.getPageFileStorage(${JSON.stringify(BOARD)})).then((v) => v["board:visits"] ?? "", (e) => e.message)`);

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

test("an untrusted page is refused; trusted once, it works without a thread and keeps its storage across a reload; Stop trusting takes it away", async ({ page }) => {
  await openBoard(page);
  await expect(page.getByTestId("file-html-frame")).not.toHaveAttribute("sandbox", /allow-same-origin/);
  await expect(body(page)).toHaveAttribute("data-error", /this page is not trusted to use Code Foundry$/);
  await page.getByTestId("page-trust").click();
  await page.getByRole("button", { name: "Trust page", exact: true }).click();
  await expect(body(page)).toHaveAttribute("data-ready", "1");
  await expect(body(page)).toHaveAttribute("data-thread", "none");
  await expect(body(page)).toHaveAttribute("data-rows", /^[1-9]/);
  await expect(inner(page).locator("#visits")).toHaveText("1");
  // The write reached the daemon before the reload.
  await expect.poll(() => stored(page)).toBe("1");
  await page.getByTestId("file-refresh").click();
  await expect(inner(page).locator("#visits")).toHaveText("2");
  // The frame loads again in the sandbox, and the real bridge refuses, saying why.
  await page.getByTestId("page-trusted").click();
  await page.getByRole("button", { name: "Stop trusting" }).click();
  await page.getByRole("button", { name: "Return to sandbox" }).click();
  await expect(body(page)).toHaveAttribute("data-error", /this page is not trusted to use Code Foundry$/);
  await expect(page.getByTestId("file-html-frame")).not.toHaveAttribute("sandbox", /allow-same-origin/);
});
