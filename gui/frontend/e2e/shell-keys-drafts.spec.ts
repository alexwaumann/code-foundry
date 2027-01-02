import { expect, test } from "@playwright/test";
import { CF, resetMock, threadPrompt } from "./fixtures";
import { openShellApp, paneNode, paneOf, rowNode, seedLayout, threadTab } from "./shell";
import { diffTab, keyboardPane, stripTabs } from "./shell-surfaces";

/**
 * The owner's keys and sidebar changes, what only a browser shows: cmd+shift+t through the keymap
 * brings back the tab cmd+w closed with the keyboard in it, from the pane or a thread's prompt;
 * cmd+t where no thread is focused opens a free terminal with the keyboard in it. Where a
 * reopened tab goes is Go's (internal/layout testdata/ops reopen_closed-*), which sections a
 * thread is in vitest's (lib/shellSections.test.ts).
 */

// A tab of no thread: a checkout's diff, which no thread links. A page of the app's own whose view
// is already its built-in, so the switch of another view changes nothing here.
const loose = { id: "t-loose", kind: "diff", params: { project: "repo-cf", worktree: `${CF}.worktrees/fix-resize` }, title: "Diff" };

test.beforeEach(async () => {
  await resetMock();
});

test("cmd+shift+t brings back the tab cmd+w closed, where it was, with the keyboard in it", async ({ page }) => {
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-1")]), paneNode("p-2", [diffTab("s-1"), loose], "t-loose")]), "p-2");
  await openShellApp(page);
  await paneOf(page, "p-2").locator('[data-testid="shell-tab"][data-tab-id="t-loose"] [role="tab"]').click();
  await expect(paneOf(page, "p-2")).toHaveAttribute("data-focused", "true");
  await expect.poll(() => keyboardPane(page)).toBe("p-2");

  await page.keyboard.press("Meta+w");
  await expect(stripTabs(paneOf(page, "p-2"))).toHaveCount(1);
  await page.keyboard.press("Meta+Shift+t");
  await expect(stripTabs(paneOf(page, "p-2"))).toHaveCount(2);
  await expect(paneOf(page, "p-2").locator('[data-testid="shell-tab"][data-tab-id="t-loose"][data-active]')).toHaveCount(1);
  await expect(paneOf(page, "p-2")).toHaveAttribute("data-focused", "true");
  await expect.poll(() => keyboardPane(page)).toBe("p-2");

  // From a thread's prompt too: the chord is the window's, not the text's.
  await paneOf(page, "p-2").locator('[data-testid="shell-tab"][data-tab-id="t-loose"] [role="tab"]').click();
  await page.keyboard.press("Meta+w");
  await expect(stripTabs(paneOf(page, "p-2"))).toHaveCount(1);
  await threadPrompt(page).click();
  await page.keyboard.press("Meta+Shift+t");
  await expect(stripTabs(paneOf(page, "p-2"))).toHaveCount(2);
  await expect.poll(() => keyboardPane(page)).toBe("p-2");
});

test("cmd+t on a tab of no thread opens a free terminal, the keyboard in it", async ({ page }) => {
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-1")]), paneNode("p-2", [loose])]), "p-2");
  await openShellApp(page);
  await paneOf(page, "p-2").locator('[data-testid="shell-tab"][data-tab-id="t-loose"] [role="tab"]').click();
  await expect.poll(() => keyboardPane(page)).toBe("p-2");
  await page.keyboard.press("Meta+t");
  const term = paneOf(page, "p-2").locator('[data-testid="shell-tab"][data-kind="terminal"]');
  await expect(term).toHaveCount(1);
  // Linked to no thread: no row under the strip names one.
  await expect(paneOf(page, "p-2").getByTestId("shell-terminal-host")).toBeVisible();
  await expect(paneOf(page, "p-2").getByTestId("shell-linked-row")).toHaveCount(0);
  await expect.poll(() => keyboardPane(page)).toBe("p-2");
});

test("after a reload the keyboard is in the focused pane's prompt, not a New thread composer in another pane", async ({ page }) => {
  // The thread focused; a New thread composer in the other pane used to take the keyboard as it mounted.
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-1")]), paneNode("p-2", [{ id: "t-c", kind: "compose", params: { project: "repo-cf" } }])]), "p-1");
  await openShellApp(page);
  await page.reload();
  await expect(page.locator('[data-testid="shell"][data-shell-mode="shell"]')).toBeVisible();
  const other = paneOf(page, "p-2").getByTestId("composer-input");
  await expect(other).toBeVisible();
  // No click first: the keyboard is where the launch put it.
  await expect(threadPrompt(page)).toBeFocused();
  await page.keyboard.type("hello");
  await expect(threadPrompt(page)).toHaveText("hello");
  await expect(other).toHaveText("");
  await expect(paneOf(page, "p-1")).toHaveAttribute("data-focused", "true");
});
