import { expect, test, type Page } from "@playwright/test";
import { CF, openApp, originalFileViews, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openThread } from "./shell";

/**
 * The patch preview. Parsing, the rows, folding, the notes and the header are vitest's
 * (previews/patch.test.ts, PatchBody.test.tsx, FileTab.test.tsx); this file keeps what needs the
 * library's CodeView in a real browser: a long patch mounts only the diffs in view.
 */

const file = (page: Page) => page.getByTestId("file-tab");

/** Opens a File tab beside the thread the way a path chip does (stores/filePanel.ts). */
async function openFile(page: Page, path: string): Promise<void> {
  await page.locator('[data-testid="shell-tab"][data-kind="thread"] [role="tab"]').click();
  const target = JSON.stringify({ project: "repo-cf", base: CF, path });
  await page.evaluate(`__cfModule("/src/stores/filePanel.ts").then((m) => m.openFileInPanel("current", ${target}))`);
  await expect(file(page)).toHaveAttribute("data-path", `${CF}/${path}`);
}

test.beforeEach(async () => {
  await resetMock();
  await originalFileViews();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

test("a 1 MiB patch mounts only the files in view, and reaches its last", async ({ page }) => {
  await openApp(page);
  await openThread(page, "s-1");
  await openFile(page, "docs/patches/big.patch");
  const rows = file(page).getByTestId("file-patch-file");
  await expect(rows.first()).toBeVisible();
  await expect(file(page).getByTestId("file-meta")).toContainText(/^[\d,]+ files · /);
  expect(await rows.count()).toBeLessThan(20);
  const box = file(page).getByTestId("file-patch").locator(":scope > div").first();
  await box.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  // The read stops at 1 MiB: the last section is the one it cut, marked as not parsed whole.
  const last = rows.last();
  await expect(last).toHaveAttribute("data-path", /module-\d+\.ts$/);
  await expect(last.getByTestId("file-patch-problem")).toBeVisible();
  expect(await rows.count()).toBeLessThan(20);
});
