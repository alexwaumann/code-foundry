import { expect, test } from "@playwright/test";
import { invocations, openApp, resetMock, row } from "./fixtures";

/**
 * Mark as unread (docs/notes/thread-mark-unread.md). The menu items, which command runs and
 * when it is offered are unit-tested (src/components/thread/ThreadMenuItems.test.tsx,
 * src/lib/markUnread.test.ts, src/keys/bindings.test.ts); the daemon's rule and its hold
 * while the thread is showing are tested in Go (internal/store/thread/unread_test.go). This
 * keeps the chord through the window's keymap.
 */

// s-3 "Fix resize race": stopped, idle at its prompt.
const IDLE = "s-3";

test.beforeEach(async () => {
  await resetMock();
});

test("cmd+shift+u marks the thread in front unread: its row shows Done", async ({ page }) => {
  await openApp(page);
  await row(page, `s:${IDLE}`).click();
  await expect(page.getByTestId("thread-pane")).toHaveAttribute("data-thread-id", IDLE);
  const status = row(page, `s:${IDLE}`).getByTestId("thread-body");
  await expect(status).not.toHaveAttribute("data-status-line", "finished");
  await page.keyboard.press("Meta+Shift+U");
  await expect(status).toHaveAttribute("data-status-line", "finished");
  expect((await invocations()).filter((i) => i.name === "thread.unread")).toHaveLength(1);
});
