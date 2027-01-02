import { expect, test } from "@playwright/test";
import { invocations, resetMock, threadsOpenAsTabs } from "./fixtures";
import { focusedPane, layoutState, openShellApp, paneNode, paneOf, rowNode, seedLayout, tabOfKind, threadTab } from "./shell";
import { nativePages } from "./page-port";

/**
 * The next thread after the last one closes. Which thread is picked, and which command carries it,
 * are unit-tested (src/lib/nextThread.test.ts, src/stores/nextThread.test.ts); the layout's rule in
 * Go (internal/layout testdata/ops *-next*) and the mock's copy in mock/layout.test.ts. This keeps
 * what only the whole app shows: a key closing the last thread in the space, and the next thread
 * showing in the same pane with the focus.
 */

test.beforeEach(async () => {
  await resetMock();
});

// Its Projects tab draws as the app draws it: the package, in its page view.
test.beforeEach(async ({ page }) => {
  await nativePages(page);
});

/** s-3 alone in the left pane (focused), the pull requests in the right one. */
async function lastThread(): Promise<void> {
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-3")]), paneNode("p-2", [{ id: "t-proj", kind: "projects", title: "Projects" }])]), "p-1");
}

/** The `next` the window sent with the last call of a command. */
async function sentNext(name: string): Promise<string> {
  const calls = (await invocations()).filter((i) => i.name === name);
  return calls.at(-1)?.args.next ?? "";
}

test("cmd+w on the last thread's tab opens the next thread in its pane, with the focus", async ({ page }) => {
  await threadsOpenAsTabs();
  await lastThread();
  await openShellApp(page);
  await page.keyboard.press("Meta+w");
  await expect.poll(() => sentNext("tab.close")).not.toBe("");
  const next = await sentNext("tab.close");
  expect(next).not.toBe("s-3");
  // The same pane, not closed or moved; the next thread in it, focused; no New thread between.
  await expect(focusedPane(page).locator(`[data-testid="thread-pane"][data-thread-id="${next}"]`)).toBeVisible();
  await expect(paneOf(page, "p-1").locator('[data-testid="shell-tab"]')).toHaveCount(1);
  await expect(tabOfKind(page, "compose")).toHaveCount(0);
  const st = await layoutState();
  expect(st.spaces[0]?.root).toMatchObject({ t: "split", kids: [{ id: "p-1" }, { id: "p-2" }] });
  expect(st.spaces[0]?.focus).toBe("p-1");
});

test("archiving the last thread under Panes opens the next one in its pane", async ({ page }) => {
  await lastThread();
  await openShellApp(page);
  await page.keyboard.press("Meta+Shift+A");
  await expect.poll(() => sentNext("thread.archive")).not.toBe("");
  const next = await sentNext("thread.archive");
  await expect(paneOf(page, "p-1").locator(`[data-testid="thread-pane"][data-thread-id="${next}"]`)).toBeVisible();
  await expect(focusedPane(page)).toHaveAttribute("data-pane-id", "p-1");
  await expect(tabOfKind(page, "compose")).toHaveCount(0);
});
