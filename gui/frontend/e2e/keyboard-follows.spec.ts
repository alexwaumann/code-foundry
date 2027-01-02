import { expect, test, type Page } from "@playwright/test";
import { MOCK_TOKEN } from "../playwright.config";
import { invokeAs, mockUrl, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openProjectsLayout, pageList, pageSection, projectsTab } from "./projectsPages";
import { openLayout } from "./shell-pages";
import { focusedPane, paneNode, paneOf, rowNode, threadTab } from "./shell";

/**
 * The keyboard follows a focus moved from outside the window (shell/keyboardFollows.ts): a call
 * that may take the user's focus (their CLI) takes the keyboard to the tab it focused, out of a
 * page's frame or a composer with text; a focus that moved by itself (here another window's own)
 * leaves it where it is. Which commits are which is tested in Go (layout_keyboard_test.go), and
 * what holds the keyboard in vitest (keyboardFollows.test.ts).
 */

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

/** A focus change made by another window: its own ApplyLayout, which names no tab for the keyboard. */
async function focusFromAnotherWindow(pane: string): Promise<void> {
  const res = await fetch(`${mockUrl}/codefoundry.v1.LayoutService/Apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${MOCK_TOKEN}` },
    body: JSON.stringify({ op: { focusPane: { paneId: pane } }, clientId: "another-window" }),
  });
  expect(res.ok, await res.clone().text()).toBe(true);
}

const prompt = (page: Page, pane: string) => paneOf(page, pane).getByTestId("composer-input");
const keyboardInFrame = (page: Page) => page.evaluate(() => document.activeElement?.tagName === "IFRAME");

/**
 * The Projects page in p-1 with the keyboard in its frame, thread s-1 in p-2. The click on a row
 * opens that project's page through project.open: its commit has come once the index is gone.
 */
async function keyboardInProjectsPage(page: Page): Promise<void> {
  const frame = await openProjectsLayout(page, rowNode([paneNode("p-1", [projectsTab()]), paneNode("p-2", [threadTab("s-1")])]), "p-1");
  await pageList(frame).locator('[role="option"]').first().click();
  await expect(pageSection(frame, "Projects")).toHaveCount(0);
  await expect.poll(() => keyboardInFrame(page)).toBe(true);
}

/** Threads s-1 (p-1) and s-2 (p-2), the keyboard in s-1's prompt with text in it. */
async function keyboardInComposerWithText(page: Page): Promise<void> {
  await openLayout(page, rowNode([paneNode("p-1", [threadTab("s-1")]), paneNode("p-2", [threadTab("s-2")])]), "p-1");
  await prompt(page, "p-1").click();
  await page.keyboard.type("half a thought");
  await expect(prompt(page, "p-1")).toBeFocused();
}

// A page's own move (project.open from a click in it) changes only its tab's params: the keyboard
// stays in the page the whole time, so a key pressed then is not lost.
test("a click from the Projects index to a project leaves the keyboard in the page: no blur", async ({ page }) => {
  const frame = await openProjectsLayout(page, rowNode([paneNode("p-1", [projectsTab()]), paneNode("p-2", [threadTab("s-1")])]), "p-1");
  const row = pageList(frame).locator('[role="option"]').first();
  await row.click();
  await expect.poll(() => keyboardInFrame(page)).toBe(true);
  // From here the page's window hears each focus and blur: the crumb back to the index and the row
  // again are both the page's own moves.
  await frame.locator("body").evaluate(() => {
    const w = window as unknown as { moves: string[] };
    w.moves = [];
    for (const k of ["focus", "blur"]) window.addEventListener(k, () => w.moves.push(k));
  });
  await frame.locator(".crumb").click();
  await expect(pageSection(frame, "Projects")).toBeVisible();
  await row.click();
  await expect(pageSection(frame, "Projects")).toHaveCount(0);
  // An ask for the page's keyboard would be served a task after the commit, well within two frames.
  await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => { requestAnimationFrame(r); }); }));
  expect(await frame.locator("body").evaluate(() => (window as unknown as { moves: string[] }).moves)).toEqual([]);
  expect(await keyboardInFrame(page)).toBe(true);
});

test("the user's CLI opening a thread takes the keyboard out of a page's frame", async ({ page }) => {
  await keyboardInProjectsPage(page);
  expect((await invokeAs("", "thread.open", { thread: "s-1" })).ok).toBe(true);
  await expect(focusedPane(page)).toHaveAttribute("data-pane-id", "p-2");
  await expect(prompt(page, "p-2")).toBeFocused();
});

test("another window's focus change leaves the keyboard in a page's frame", async ({ page }) => {
  await keyboardInProjectsPage(page);
  await focusFromAnotherWindow("p-2");
  await expect(focusedPane(page)).toHaveAttribute("data-pane-id", "p-2");
  expect(await keyboardInFrame(page)).toBe(true);
});

test("the user's CLI focusing a tab takes the keyboard out of a composer with text, which keeps it", async ({ page }) => {
  await keyboardInComposerWithText(page);
  expect((await invokeAs("", "tab.focus", { tab: "t-s-2" })).ok).toBe(true);
  await expect(prompt(page, "p-2")).toBeFocused();
  await expect(prompt(page, "p-1")).toHaveText("half a thought");
});

test("another window's focus change leaves the keyboard in a composer with text", async ({ page }) => {
  await keyboardInComposerWithText(page);
  await focusFromAnotherWindow("p-2");
  await expect(focusedPane(page)).toHaveAttribute("data-pane-id", "p-2");
  await expect(prompt(page, "p-1")).toBeFocused();
  await page.keyboard.type(", and the rest");
  await expect(prompt(page, "p-1")).toHaveText("half a thought, and the rest");
});

test("a thread's CLI without --focus moves neither the focus nor the keyboard", async ({ page }) => {
  await keyboardInComposerWithText(page);
  expect((await invokeAs("s-2", "thread.open", { thread: "s-3" })).ok).toBe(true);
  await expect(focusedPane(page)).toHaveAttribute("data-pane-id", "p-1");
  await expect(prompt(page, "p-1")).toBeFocused();
});
