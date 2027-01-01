import { expect, test } from "@playwright/test";
import { invocations, mockPost, openApp, resetMock } from "./fixtures";

// Which quote a Reply makes and what a quoted task sends: unit-tested in src/ember/lib/emberReply.test.ts and
// src/stores/sendDraft.test.ts. Here: the action showing on hover and keyboard focus, the chip in the real
// composer with the keyboard there, and the message Ember receives.

test("Reply on Ember's message and on a result card puts a quote chip in the composer, with the keyboard there", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true&versions=2");
  await page.setViewportSize({ width: 1100, height: 900 });
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  const editor = chat.getByTestId("thread-composer").locator('[contenteditable="true"]');
  const chips = editor.locator('[data-testid="prompt-tag"][data-tag-kind="cite"]');
  const message = chat.locator('.cf-ember-entry[data-speaker="ember"]').filter({ hasText: "The release notes are up" });
  const reply = message.getByRole("button", { name: "Reply", exact: true });
  await expect(message).toBeVisible();
  // The last result's saved screenshot comes after its reads, and the list, following the bottom,
  // moves up by its height: the message would leave the pointer, which stays where it was.
  await expect(chat.locator('img[alt^="Preview v"]')).toBeVisible();
  await expect(reply).toHaveCSS("opacity", "0");
  await message.hover();
  await expect(reply).toHaveCSS("opacity", "1");
  await reply.click();
  await expect(editor).toBeFocused();
  await expect(chips).toHaveCount(1);
  await expect(chips.first()).toContainText("The release notes are");
  await page.keyboard.type("Thanks");
  // Keyboard: the action shows while it has focus.
  await reply.focus();
  await page.mouse.move(0, 0);
  await expect(reply).toHaveCSS("opacity", "1");
  const card = chat.getByRole("region", { name: "Add release notes for 0.20" });
  await card.getByRole("button", { name: "Reply to Add release notes for 0.20" }).click();
  await expect(editor).toBeFocused();
  await expect(chips).toHaveCount(2);
  await page.keyboard.press("Enter");
  await expect(chips).toHaveCount(0);
  const sent = (await invocations()).filter((i) => i.name === "thread.send").at(-1);
  // Two quotes go as numbered references; the quoted task joins the message to its request.
  const text = sent?.args.text ?? "";
  expect(text).toMatch(/^Continue request \[[^\]]+\]\n/);
  expect(text).toContain("Add release notes for 0.20 (task t-1a2b3c4d)");
  expect(text).toContain("The release notes are up");
  await expect(chat.getByTestId("thread-user").last().locator('[data-tag-kind="cite"]')).toHaveCount(2);
});
