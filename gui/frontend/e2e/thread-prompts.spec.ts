import { expect, test, type Page } from "@playwright/test";
import { invocations, leaveSidebar, mockPost, openApp, openTooltip, resetMock, threadCalls, infoCardOff } from "./fixtures";
import { openRowThread } from "./shell-threads";

/**
 * Answering a thread (rendered threads PR 3, docs/notes/rendered-threads-3-interaction.md):
 * the docked permission and question prompts over the mock's scripted thread
 * (mock/thread.ts), their keyboard and Escape not interrupting.
 */

test.beforeEach(async () => {
  await resetMock();
  // Written for a conversation with no card beside it (layout.thread_info is on by default).
  await infoCardOff();
});

type State = "permission" | "question" | "streaming" | "multi" | "subagent";

async function openThread(page: Page, state: State, scheme: "dark" | "light" = "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await mockPost(`thread?state=${state}`);
  await openApp(page);
  // A thread asking waits under Needs you: its row's first line opens it (the title opens its popup).
  await openRowThread(page, "s-r1");
  await expect(page.getByTestId("thread-timeline").locator("[data-row-type]").first()).toBeVisible();
  await leaveSidebar(page, editor(page));
}

async function responds(): Promise<string[]> {
  return (await threadCalls()).filter((c) => c.startsWith("respond"));
}

const composer = (page: Page) => page.getByTestId("thread-composer");
const editor = (page: Page) => composer(page).locator('[contenteditable="true"]');

async function editorFocused(page: Page): Promise<boolean> {
  return page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable);
}

// The permission panel, deny with a reason, the question panel (Other, a multi-select) and Allow
// answering at once: unit-tested in src/components/thread/PendingPrompt.test.tsx. What the
// thread does after the answer (Claude's reply, the denied or ran row) is the mock's script;
// the sidebar's Permission line and the window title's count: SidebarRow.test.tsx, threads.test.ts.

test("keyboard: the editor keeps its digits, Tab walks the card, Shift+Tab reaches the prompt whose digits answer, Escape hands focus back", async ({ page }) => {
  await openThread(page, "permission");
  const prompt = page.getByTestId("thread-permission");
  await editor(page).click();
  // A message that starts with a digit stays a message (it once allowed the docked force-push).
  await page.keyboard.type("1. run the tests");
  await expect(page.getByTestId("composer-prompt")).toHaveAttribute("data-value", "1. run the tests");
  expect(await responds()).toEqual([]);

  // WebKit skips buttons on Tab: the card's own cycle reaches attach, and Shift+Tab comes back.
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("thread-attach")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => editorFocused(page)).toBe(true);
  for (let i = 0; i < "1. run the tests".length; i++) await page.keyboard.press("Backspace");
  await expect(page.getByTestId("composer-prompt")).toHaveAttribute("data-value", "");

  // Shift+Tab from the editor focuses the prompt; Escape returns to the editor.
  await page.keyboard.press("Shift+Tab");
  await expect(prompt).toBeFocused();
  await page.keyboard.press("Escape");
  await expect.poll(() => editorFocused(page)).toBe(true);

  // 3 opens the reason; Escape cancels it and nothing is sent.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("3");
  await expect(page.getByTestId("thread-deny-reason")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("thread-deny-reason")).toHaveCount(0);
  await expect(prompt).toBeFocused();
  expect(await responds()).toEqual([]);

  // 2 reviews a session grant. Escape backs out and Enter explicitly confirms.
  await page.keyboard.press("2");
  await expect(prompt.getByTestId("thread-session-scope")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await responds()).toEqual([]);
  await page.keyboard.press("2");
  await page.keyboard.press("Enter");
  await expect.poll(responds).toEqual(["respond s-r1 allow-session req-push"]);
  await expect(page.getByTestId("composer-prompt")).toHaveAttribute("data-value", "");
  await expect.poll(() => editorFocused(page)).toBe(true);
});

// A failed answer bringing the prompt back with an error toast: src/stores/threadActions.test.ts ("a failed answer brings the prompt back once…"), src/stores/openRequests.test.ts and src/stores/commands.test.ts (the failure toast).

// Parallel requests stacked oldest first, each answerable (the older by key while focused), an
// Edit's change: unit-tested in src/components/thread/PendingPrompt.test.tsx.

// The agent's label and answering: unit-tested in src/components/thread/PendingPrompt.test.tsx.
// Left here: the tooltip only when the label is cut short (scrollWidth, a real layout).
test("a subagent's label cut short by a narrow prompt has a tooltip", async ({ page }) => {
  // The compact thread width keeps the prompt's header narrow enough to cut the label short.
  await mockPost("settings/external?appearance.thread_width=compact");
  await openThread(page, "subagent");
  const chip = page.getByTestId("thread-permission").getByTestId("thread-asking-agent");
  await expect(chip).toHaveText("general-purpose · Write the changelog entry");
  expect(await chip.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await chip.hover();
  await expect(openTooltip(page)).toHaveText("general-purpose · Write the changelog entry");
  await page.mouse.move(0, 0);
  await expect(openTooltip(page)).toHaveCount(0);
});

test("the editor keeps digits and Shift+Tab hands the question its keys", async ({ page }) => {
  await openThread(page, "question");
  const q = page.getByTestId("thread-question");
  await editor(page).click();
  await page.keyboard.press("2");
  await expect(page.getByTestId("composer-prompt")).toHaveAttribute("data-value", "2");
  await page.keyboard.press("Shift+Tab");
  await expect(q).toBeFocused();
  await page.keyboard.press("2");
  await expect(q.getByRole("radio").nth(1)).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Enter");
  await expect(q).toContainText("2 of 2");
  await page.keyboard.press("1");
  await page.keyboard.press("Enter");
  await expect.poll(responds).toHaveLength(1);
  const sent = (await invocations()).find((i) => i.name === "thread.respond");
  expect(Object.values(JSON.parse(sent?.args.answer ?? "{}") as Record<string, string>)).toEqual(["Push to a new branch", "Yes"]);
});

test("Escape never interrupts a running turn (editor or timeline); the Interrupt button does", async ({ page }) => {
  await openThread(page, "streaming");
  const interrupts = async () => (await threadCalls()).filter((c) => c.startsWith("interrupt"));
  // The empty editor.
  await editor(page).click();
  await page.keyboard.press("Escape");
  // The timeline (the pane focused).
  await page.getByTestId("thread-timeline").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  expect(await interrupts()).toEqual([]);
  await expect(page.getByTestId("thread-interrupt")).toBeVisible();

  await page.getByTestId("thread-interrupt").click();
  await expect.poll(threadCalls).toContain("interrupt s-r1");
  await expect(page.locator('[data-testid="thread-turn-header"]:not([data-live])').last()).toContainText("Interrupted");
  await expect(page.getByTestId("thread-interrupt")).toHaveCount(0);
  // No success toast for an interrupt: the header says it.
  await expect(page.getByText("interrupted thread s-r1")).toHaveCount(0);
});

// An effort change while busy waits for the turn, when idle it applies at once: unit-tested in
// src/components/thread/ThreadComposer.test.tsx (the "Set reasoning to" note is the daemon's).

// Answering a request Claude withdrew (a plain notice, no error, the prompt stays gone):
// unit-tested in src/components/thread/PendingPrompt.test.tsx; its timeline row stops waiting
// when the daemon resolves the request (rows.test.tsx, "a tool waiting for permission").

test("fields keep their keys: the Other field and the deny reason take digits and Escape; an open reason ignores 1 and 2", async ({ page }) => {
  await openThread(page, "question");
  const q = page.getByTestId("thread-question");
  await q.getByTestId("thread-question-other").click();
  const other = q.getByLabel("Other answer");
  await other.click();
  await page.keyboard.type("12");
  await expect(other).toHaveValue("12");
  await expect(q.getByRole("radio").nth(0)).toHaveAttribute("aria-checked", "false");
  // Escape leaves the field for the prompt; it does not skip.
  await page.keyboard.press("Escape");
  await expect(q).toBeFocused();
  // Enter on a focused action button is the button's own: Skip skips, it does not submit.
  await q.getByTestId("thread-question-skip").focus();
  await page.keyboard.press("Enter");
  await expect.poll(responds).toEqual(["respond s-r1 deny req-push-q"]);

  await openThread(page, "permission");
  const prompt = page.getByTestId("thread-permission");
  await prompt.focus();
  await page.keyboard.press("3");
  const reason = prompt.getByTestId("thread-deny-reason");
  await expect(reason).toBeFocused();
  await page.keyboard.type("2 tests fail");
  await expect(reason).toHaveValue("2 tests fail");
  // Back on the prompt, 1 and 2 do not allow while the reason is open; 3 returns to it.
  await prompt.focus();
  await page.keyboard.press("1");
  await page.keyboard.press("2");
  await page.keyboard.press("3");
  await expect(reason).toBeFocused();
  await expect(reason).toHaveValue("2 tests fail");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await responds()).slice(1)).toEqual(["respond s-r1 deny req-push message=2 tests fail"]);
});

// A question's pages and picks surviving the timeline streaming meanwhile: unit-tested in
// src/components/thread/PendingPrompt.test.tsx.
