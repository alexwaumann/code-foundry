import { expect, test, type Page } from "@playwright/test";
import { CF, invokeAs, openApp, resetMock, row, threadsOpenAsTabs } from "./fixtures";
import { openRowThread } from "./shell-threads";

/**
 * view.open.file, view.open.diff and view.open.pr (and their old view.panel.* names) from inside
 * a thread (docs/notes/control-5-fixes.md, shell-22-retire-verbs.md): the model in s-1 opens a
 * file, a changed file's diff and a pull request as tabs linked to it while the user looks at
 * s-2. Nothing in the window changes; the tabs are beside s-1 when the user goes to it.
 */

/** The tabs linked to a thread (files, diffs, pull requests), in strip order. */
const linkedTabs = (page: Page) => page.locator('[data-testid="shell-tab"]:is([data-kind="file"], [data-kind="diff"], [data-kind="pullrequest"])');

/** Runs a command as the CLI inside thread s-1 would (no active view). */
async function inS1(name: string, args: Record<string, string>): Promise<string> {
  const res = await invokeAs("s-1", name, args);
  expect(res.ok).toBe(true);
  return res.message;
}

test.beforeEach(async () => {
  await resetMock();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

// What each item verb opens: internal/command commands_view_open_test.go; when and where a tab of a
// thread that is not on screen opens: internal/layout testdata/ops (opened). Left here: the window
// staying as it is while another thread is shown, and the tabs there with s-1, under the new names
// and the old.
test("a thread's model opens a file, a diff and a pull request in its own panel; the window stays on the user's thread", async ({ page }) => {
  await openApp(page);
  await openRowThread(page, "s-2");
  await expect(page.getByTestId("thread-pane")).toHaveAttribute("data-thread-id", "s-2");

  // The daemon's PanelResult message, the same for each kind.
  const beside = /^opened tab t-\w+ beside thread s-1; windows=1$/;
  expect(await inS1("view.open.file", { path: `${CF}/README.md`, line: "3" })).toMatch(beside);
  expect(await inS1("view.panel.diff", { path: `${CF}/README.md` })).toMatch(beside);
  expect(await inS1("view.open.pr", { number: "145" })).toMatch(beside);

  // The user's view did not change: s-2's tab is the only one.
  await expect(page.getByTestId("shell-tab")).toHaveCount(1);
  await expect(linkedTabs(page)).toHaveCount(0);
  await expect(page.getByTestId("thread-pane")).toHaveAttribute("data-thread-id", "s-2");

  // With s-1 its three tabs come, the newest in front. A Diff tab is named by its comparison.
  await row(page, "s:s-1").click();
  await expect(page.getByTestId("thread-pane")).toHaveAttribute("data-thread-id", "s-1");
  await expect(linkedTabs(page)).toHaveCount(3);
  await expect(page.locator('[data-testid="shell-tab"][data-kind="file"]')).toHaveText("README.md");
  await expect(page.locator('[data-testid="shell-tab"][data-kind="diff"]')).toHaveText("Diff");
  await expect(page.locator('[data-testid="shell-tab"][data-kind="pullrequest"]')).toHaveAttribute("data-active", "true");
  await expect(page.getByTestId("pr-title")).toHaveText("fix(terminal): resize race between attach and first output");

  // The file and diff tabs themselves: e2e/file-tabs.spec.ts and src/components/diff/DiffView.test.tsx.
});
