import { expect, test, type Page } from "@playwright/test";
import { invocations, mockPost, openApp, resetMock, row, threadPrompt } from "./fixtures";

// The thread composer's failed-prompt notice (docs/notes/composer-failed-notice.md) over
// the mock's scripted thread s-r1: a turn that ends in error before any text (POST
// /__mock/thread/fail-turn), and a turn whose request failed with Claude Code's API-error
// text (POST /__mock/thread/api-error). A message Claude did not start for ("crashed") is not
// sent: its own bubble has Re-send and Cancel and the notice passes it over (the rule:
// src/lib/failedPrompt.test.ts; the bubble's Cancel: e2e/thread-cancel-message.spec.ts).

test.beforeEach(async () => {
  await resetMock();
});

const TURN_FAILED = "The request failed (error during execution), so your message was not sent.";

async function openThread(page: Page, state: "crashed" | "idle", scheme: "dark" | "light" = "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await mockPost(`thread?state=${state}`);
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(page.getByTestId("thread-timeline").locator("[data-row-type]").first()).toBeVisible();
}

const note = (page: Page) => page.getByTestId("thread-composer").getByTestId("thread-failed-note");
const prompt = (page: Page) => page.getByTestId("thread-composer").getByTestId("composer-prompt");

/** The args of every thread.send the GUI invoked, oldest first. */
async function sends(): Promise<Record<string, string>[]> {
  return (await invocations()).filter((i) => i.name === "thread.send").map((i) => i.args);
}

/** Reaches the scripted reply's text ("Got it: I'll take a look now."). */
async function replied(page: Page): Promise<void> {
  await expect(page.getByTestId("thread-pane").locator('[data-testid="thread-text"]').last()).toContainText("Got it: I'll take a look now.", { timeout: 10_000 });
}

/** Sends "Run the tests" with the mock's next turn ending in error before any text. */
async function sendIntoFailedTurn(page: Page): Promise<void> {
  await mockPost("thread/fail-turn");
  await threadPrompt(page).click();
  await page.keyboard.type("Run the tests");
  await page.keyboard.press("Enter");
  await expect(note(page).getByTestId("thread-failed-reason")).toHaveText(TURN_FAILED);
}

// The reason, its icon, the two buttons, Send again's thread.send args, the notice going and the draft untouched:
// unit-tested in src/components/thread/ThreadComposerSend.test.tsx. What stays: one line high, and the Tab order.
test("a failed turn: the notice is one line; Edit and Send again are tabbable in order", async ({ page }) => {
  await openThread(page, "idle");
  await sendIntoFailedTurn(page);
  const box = await note(page).boundingBox();
  expect(box?.height).toBeLessThan(48);
  // Both are tabbable, in order (WebKit's Tab skips buttons unless full keyboard access is on: Alt+Tab).
  await note(page).getByTestId("thread-failed-edit").focus();
  await page.keyboard.press("Alt+Tab");
  await expect(note(page).getByTestId("thread-failed-resend")).toBeFocused();
});

// A prompt's tags and attachments back as draft text: unit-tested in src/lib/failedPrompt.test.ts (draftOfSent).
test("Edit puts the prompt back after the draft and focuses it; sending clears the notice", async ({ page }) => {
  await openThread(page, "idle");
  await sendIntoFailedTurn(page);
  await threadPrompt(page).click();
  await page.keyboard.type("First this");
  await note(page).getByTestId("thread-failed-edit").click();
  await expect(prompt(page)).toHaveAttribute("data-value", "First this\n\nRun the tests");
  await expect(threadPrompt(page)).toBeFocused();
  // Edit does not dismiss it: only a send (or Claude's reply) does.
  await expect(note(page)).toBeVisible();

  await page.keyboard.press("Enter");
  await expect(note(page)).toHaveCount(0);
  await expect.poll(async () => (await sends()).length).toBe(2);
  expect((await sends())[1]?.text).toBe("First this\n\nRun the tests");
  await replied(page);
  await expect(note(page)).toHaveCount(0);
});

// A turn that ends in error before any text, and any message sent clearing it: unit-tested in
// src/components/thread/ThreadComposerSend.test.tsx.
// An API error in place of a reply: the notice and Send again in src/components/thread/ThreadComposerSend.test.tsx; the
// red error row with no answer and no Copy reply in src/components/thread/rows.test.tsx.
// The reason's first line without Claude Code's prefix, and Edit with no draft: unit-tested in src/lib/failedPrompt.test.ts
