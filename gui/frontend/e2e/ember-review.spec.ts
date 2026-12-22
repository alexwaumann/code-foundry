import { expect, test } from "@playwright/test";
import { CF, mockPost, mockUrl, openApp, resetMock } from "./fixtures";
import { openFromMore } from "./emberMore";

test("review keeps focus in Ember and stacks the worker’s two images in a narrow window", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true");
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  const card = chat.getByRole("region", { name: "Add release notes for 0.20" });
  // Two cards of distinct heights stand in for a screenshot before and after: the blocked
  // wails card, and the notes card that Ember's reply on their two-line outcome brings.
  const base = await chat.getByRole("region", { name: "Bump wails to v3.1" }).screenshot();
  const args = { id: "t-1a2b3c4d", outcome: "Published the notes.\nRefreshed the screenshot." };
  await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.done", ${JSON.stringify(args)}, {quiet:true}))`);
  await mockPost("ember/deliver?task=t-1a2b3c4d");
  const review = card.getByRole("button", { name: /Review/ });
  await expect(review).toBeVisible();
  const working = await card.screenshot();
  const fixture = async (file: string, a: Buffer, b: Buffer) => {
    const res = await fetch(`${mockUrl}/__mock/compare/fixture`, {
      method: "POST", body: JSON.stringify({ path: `${CF}/${file}`, base: a.toString("base64"), working: b.toString("base64") }),
    });
    expect(res.ok).toBe(true);
  };
  await fixture("docs/notes.md", Buffer.from("# Draft\n"), Buffer.from("# Release notes\n"));
  await fixture("docs/result.png", base, working);
  await review.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Review" });
  await dialog.getByText("notes.md", { exact: true }).click();
  await expect(dialog.getByTestId("diff-code").getByText("Release notes")).toBeVisible();
  const files = dialog.getByRole("listbox", { name: "Changed files" });
  await files.press("ArrowDown");
  await files.press("Enter");
  const images = dialog.getByRole("img");
  await expect.poll(async () => {
    const [oldHeight, newHeight] = await images.evaluateAll((els) => els.map((el) => (el as HTMLImageElement).naturalHeight));
    return !!oldHeight && !!newHeight && newHeight > oldHeight;
  }).toBe(true);
  const positions = () => images.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
  await expect.poll(async () => new Set(await positions()).size).toBe(1);
  await page.setViewportSize({ width: 414, height: 750 });
  await expect.poll(async () => new Set(await positions()).size).toBe(2);
  // The images stack by a container query, at once; the file list goes from beside the file to
  // above it a render later. Until then its 260px leave the file's header too little room.
  await expect(dialog.getByTestId("diff-file-list")).toHaveAttribute("data-layout", "top");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole("radio", { name: "Both" }).press("ArrowRight");
  await expect(dialog.getByRole("radio", { name: "After" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(review).toBeFocused();
});

test("a review returns to the same result and the decision follows the selected piece through the resident stream", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true");
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  const title = "Add release notes for 0.20";
  const card = chat.getByRole("region", { name: title });
  await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.done", {id:"t-1a2b3c4d",outcome:"Notes ready."}, {quiet:true}))`);
  await mockPost("ember/deliver?task=t-1a2b3c4d");
  const review = card.getByRole("button", { name: "Review " + title });
  await review.click();
  const dialog = page.getByRole("dialog", { name: "Review" });
  await dialog.getByRole("button", { name: "Request changes" }).click();
  await dialog.getByRole("textbox", { name: "Request changes" }).fill("A note for the parent only");
  await page.setViewportSize({ width: 385, height: 715 });
  await dialog.getByRole("combobox", { name: "Completed task" }).click();
  await page.getByRole("option", { name: /t-2b3c4d5e/ }).click();
  await page.setViewportSize({ width: 1130, height: 840 });
  await dialog.getByRole("button", { name: "Request changes" }).click();
  const note = dialog.getByRole("textbox", { name: "Request changes" });
  await expect(note).toHaveValue("");
  await note.fill("Double-check the pull request count.");
  await dialog.getByRole("button", { name: "Send request" }).click();
  await expect(review).toBeFocused();
  const decision = card.getByTestId("ember-review-status");
  await expect(decision).toContainText("Changes requested");
  await expect(decision).toContainText("List the PRs");
  await expect(decision).toBeInViewport();
  await decision.click();
  await expect(chat.getByTestId("thread-user").filter({ hasText: "Double-check the pull request count." })).toBeInViewport();
});

test("an earlier decision leads back to chat and a Reply to the request rejoins it", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true");
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  const history = page.getByRole("dialog", { name: "Requests" });
  const reveal = history.getByRole("button", { name: /^Release notes for 0.20 and Wails upgrade/ });
  await openFromMore(chat, "Requests");
  await expect(history.getByRole("searchbox")).toBeFocused();
  await history.getByRole("searchbox").fill("link each release note");
  await reveal.click();
  await history.getByRole("button", { name: /Decision.*Leave wails for now/ }).click();
  await expect(chat.getByTestId("thread-user").filter({ hasText: "Leave wails for now" })).toBeInViewport();
  await openFromMore(chat, "Requests");
  await history.getByRole("button", { name: "Reply to Release notes for 0.20 and Wails upgrade" }).click();
  const editor = chat.locator('[contenteditable="true"]').first();
  await expect(editor).toBeFocused();
  await expect(editor.locator('[data-testid="prompt-tag"][data-tag-kind="cite"]')).toHaveCount(1);
  const note = "Keep the dependency change separate.";
  await page.keyboard.type(note);
  await page.keyboard.press("Enter");
  await expect(editor.locator('[data-testid="prompt-tag"][data-tag-kind="cite"]')).toHaveCount(0);
  const sent = chat.getByTestId("thread-user").filter({ hasText: note });
  await expect(sent.getByTestId("thread-tag")).toContainText("Release notes for 0.20");
  await expect(sent).toBeInViewport();
  await openFromMore(chat, "Requests");
  await reveal.click();
  await expect(history.getByRole("button", { name: /Follow-up.*Keep the dependency change separate/ })).toBeVisible();
});
