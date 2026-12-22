import { expect, test, type Page } from "@playwright/test";
import { CF, mockPost, mockUrl, openApp, resetMock } from "./fixtures";
import { openFromMore } from "./emberMore";

async function preview(page: Page) {
  await resetMock();
  await mockPost("ember?enabled=true");
  await page.setViewportSize({ width: 1370, height: 840 });
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  const card = chat.getByRole("region", { name: "Add release notes for 0.20" });
  // A working task is a live line; stuck, Ember's reply brings its card to the chat's end.
  await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.update", {id:"t-1a2b3c4d",state:"blocked"}, {quiet:true}))`);
  await mockPost("ember/deliver?task=t-1a2b3c4d");
  await card.scrollIntoViewIfNeeded();
  const editor = chat.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await editor.fill("A separate idea for tomorrow");
  await card.getByRole("button", { name: "Open preview" }).click();
  const panel = chat.getByRole("complementary", { name: "Preview" });
  const focus = chat.getByRole("button", { name: /^Focus on Release notes/ });
  await expect(panel).toBeVisible();
  return { chat, card, panel, editor, focus };
}

test("preview stays beside one composer, Escape restores the main draft before closing the preview", async ({ page }) => {
  const { chat, editor, focus, panel } = await preview(page);
  await expect(editor).toHaveText("A separate idea for tomorrow");
  await expect.poll(async () => (await panel.evaluate((el) => el.getBoundingClientRect().left)) >= (await editor.evaluate((el) => el.getBoundingClientRect().right))).toBe(true);
  await focus.click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText("");
  await page.keyboard.type("Use shorter links");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveText("A separate idea for tomorrow");
  await expect(editor).toBeFocused();
  await focus.click();
  await expect(editor).toHaveText("Use shorter links");
  await page.getByTestId("top-bar-sidebar-toggle").click();
  await expect(page.getByTestId("sidebar-rail")).toBeVisible();
  await page.setViewportSize({ width: 420, height: 715 });
  const back = chat.getByRole("button", { name: "Back to main chat" });
  await expect(back).toBeInViewport({ ratio: 1 });
  await expect(panel).toBeInViewport({ ratio: 1 });
  await expect(chat.getByTestId("ember-focus-bar")).toBeInViewport({ ratio: 1 });
  await back.click();
  await expect(editor).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(editor).toHaveText("A separate idea for tomorrow");
});

test("a sent Focus reply stays at the tail, links back to the request and remains findable after Back", async ({ page }) => {
  const { chat, editor, focus } = await preview(page);
  await focus.click();
  const message = "Keep the upgrade separate from the release.";
  await expect(editor).toBeFocused();
  await page.keyboard.type(message);
  await page.keyboard.press("Enter");
  const sent = chat.getByTestId("thread-user").filter({ hasText: message });
  await expect(sent).toBeInViewport();
  await mockPost("thread/stream?id=s-resident-ember&text=I%20kept%20the%20upgrade%20separate.");
  await mockPost("thread/finish?id=s-resident-ember&rest=");
  const answer = chat.getByTestId("thread-text").filter({ hasText: "I kept the upgrade separate." });
  await expect(answer).toBeInViewport();
  await expect(sent).toBeInViewport();
  const link = chat.getByRole("button", { name: /Go to Focus request · Release notes/ });
  await expect(link).toHaveCount(2);
  if (process.env.SHOTS) {
    await page.mouse.move(0, 0);
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await chat.screenshot({ path: process.env.SHOTS + "/focus-journal-" + scheme + ".png", scale: "css", animations: "disabled" });
    }
  }
  await link.last().click();
  await expect(chat.getByTestId("thread-user").filter({ hasText: "Write the release notes" })).toBeInViewport();
  await expect(chat.getByTestId("ember-live-line").filter({ hasText: "Add release notes for 0.20" })).toBeInViewport();
  await chat.getByRole("button", { name: "Back to main chat" }).click();
  await expect(editor).toHaveText("A separate idea for tomorrow");

  await openFromMore(chat, "Requests");
  const history = page.getByRole("dialog", { name: "Requests" });
  await history.getByRole("button", { name: /^Release notes for 0.20 and Wails upgrade/ }).click();
  await history.getByRole("button", { name: /Follow-up.*Keep the upgrade separate/ }).click();
  await expect(sent).toBeInViewport();
  await expect(answer).toBeInViewport();
  await expect(link).toHaveCount(2);
  await expect(editor).toHaveText("A separate idea for tomorrow");
  await expect(focus).toBeVisible();
});

test("reopening a preview compares the two saved captures after the working file changes", async ({ page }) => {
  const { chat, card, panel, focus, editor } = await preview(page);
  const first = await card.screenshot();
  const second = await panel.screenshot();
  const fixture = async (working: Buffer) => {
    const result = await fetch(mockUrl + "/__mock/compare/fixture", {
      method: "POST", body: JSON.stringify({ path: CF + "/docs/result.png", base: Buffer.from("base").toString("base64"), working: working.toString("base64") }),
    });
    expect(result.ok).toBe(true);
  };
  const task = async (command: string, change: Record<string, string>) => {
    const args = { id: "t-1a2b3c4d", ...change };
    await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.${command}", ${JSON.stringify(args)}, {quiet:true}))`);
  };
  await fixture(first);
  await task("done", { outcome: "Wrote the release notes." });
  await mockPost("ember/deliver?task=t-1a2b3c4d");
  await expect(panel.getByRole("button", { name: "Approve v1" })).toBeVisible();
  await task("update", { state: "doing" });
  await fixture(second);
  await task("done", { outcome: "Added links to the pull requests." });
  await mockPost("ember/deliver?task=t-1a2b3c4d");
  await expect(panel.getByRole("button", { name: "Approve v2" })).toBeVisible();
  await panel.getByRole("button", { name: "Close preview" }).click();
  await fixture(await editor.screenshot());
  await card.getByRole("button", { name: "Open preview" }).click();
  await panel.getByRole("button", { name: "Compare with v1" }).click();
  const heights = () => panel.getByRole("img").evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).naturalHeight));
  await expect.poll(heights).toEqual([first.readUInt32BE(20), second.readUInt32BE(20)]);
  await focus.click();
  await expect(editor).toBeFocused();
  await chat.getByRole("button", { name: "Back to main chat" }).click();
  await expect.poll(heights).toEqual([first.readUInt32BE(20), second.readUInt32BE(20)]);
  await panel.getByRole("button", { name: "Approve v2" }).click();
  await expect(card.getByTestId("ember-review-status")).toContainText("Approved");
  await expect(editor).toHaveText("A separate idea for tomorrow");
});
