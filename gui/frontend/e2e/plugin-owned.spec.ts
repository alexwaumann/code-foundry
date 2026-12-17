import { expect, test, type Page } from "@playwright/test";
import { expectTerminalText, openHelloDemo, resetMock, row, threadsOpenAsTabs } from "./fixtures";

/**
 * A plugin's own thread and terminal, opened in tabs from the hello demo: its backend runs the
 * app's commands when its page's actions ask for them. This browser has no native page, so the
 * demo shows as its details, whose buttons are the same actions.
 */

const button = (page: Page, name: string) => page.getByTestId("plugin-surface").getByRole("button", { name, exact: true });

test.beforeEach(async () => {
  await resetMock();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

test("the plugin's thread opens in a tab with its composer, and stays out of the sidebar", async ({ page }) => {
  await openHelloDemo(page);
  await button(page, "Open the assistant").click();
  const thread = page.locator('[data-testid="thread-pane"][data-thread-id="s-hello-assistant"]');
  await expect(thread.getByTestId("thread-timeline")).toContainText("say hello in one line");
  await expect(thread.getByTestId("thread-composer")).toBeVisible();
  await expect(row(page, "s:s-hello-assistant")).toHaveCount(0);
});

test("the plugin's terminal opens in a tab, live", async ({ page }) => {
  await openHelloDemo(page);
  await button(page, "Open the clock").click();
  const host = page.getByTestId("shell-terminal-host");
  await expect(host).toHaveAttribute("data-terminal-id", "t-hello-clock");
  await expect(host).toHaveAttribute("data-attach-phase", "live");
  await expectTerminalText(page, /\d\d:\d\d:\d\d/);
});
