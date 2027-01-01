import { expect, test } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";
import { openFromMore } from "./emberMore";

test("a started task's live line scrolls to the card its delivering reply brought; its disclosure opens in place on a narrow pane", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true&versions=2");
  await page.setViewportSize({ width: 740, height: 810 });
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  const card = chat.getByRole("region", { name: "Add release notes for 0.20" });
  await expect(card).toBeInViewport();
  const line = chat.getByTestId("ember-live-line").filter({ hasText: "Add release notes for 0.20" });
  const timeline = chat.getByTestId("thread-timeline");
  await timeline.hover();
  await expect(async () => {
    await page.mouse.wheel(0, -300);
    await expect(line).toBeInViewport({ timeout: 300 });
  }).toPass();
  await expect(card).not.toBeInViewport();
  await expect(line).toHaveAccessibleName("Add release notes for 0.20, Done, go to result");
  await line.press("Enter");
  await expect(card).toBeInViewport({ ratio: 1 });
  const toggle = card.getByRole("button", { name: "1 thread" });
  const top = await toggle.evaluate((el) => el.getBoundingClientRect().top);
  await toggle.press("Space");
  const worker = card.getByRole("button", { name: /Open thread/ });
  await expect(worker).toBeInViewport({ ratio: 1 });
  await expect(toggle).toBeFocused();
  expect(await toggle.evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(top, 0);
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // A real board update lengthens the same result. The summary can expand and shrink
  // without closing the thread list or losing its place.
  const args = { id: "t-1a2b3c4d", outcome: Array.from({ length: 10 }, (_, i) => `Release note ${String(i + 1)}`).join("\n") };
  await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.done", ${JSON.stringify(args)}, {quiet:true}))`);
  // Closed again: Ember's next reply naming it brings the card there.
  await mockPost("ember/deliver?task=t-1a2b3c4d");
  const more = card.getByRole("button", { name: "Show more" });
  await expect(more).toBeVisible();
  const folded = await card.evaluate((el) => el.clientHeight);
  await more.click();
  await expect.poll(() => card.evaluate((el) => el.clientHeight)).toBeGreaterThan(folded);
  await card.getByRole("button", { name: "Show less" }).click();
  await expect.poll(() => card.evaluate((el) => el.clientHeight)).toBe(folded);
  await worker.click();
  await expect(page.getByTestId("thread-pane").locator('[data-testid="thread-timeline"]')).toBeVisible();
});

test("the saved capture opens Preview and Activity preserves the focused editor on a narrow pane", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true&versions=2");
  await page.setViewportSize({ width: 1370, height: 980 });
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  await chat.getByRole("region", { name: "Add release notes for 0.20" }).scrollIntoViewIfNeeded();
  const image = chat.getByRole("img", { name: /Preview v2/ });
  await expect.poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalHeight)).toBeGreaterThan(0);
  await image.click();
  const preview = chat.getByRole("complementary", { name: "Preview" });
  await expect(preview.getByRole("img", { name: /v2: docs/ })).toBeInViewport();
  await chat.getByRole("button", { name: /^Focus on Release notes/ }).click();
  await page.getByTestId("top-bar-sidebar-toggle").click();
  await page.setViewportSize({ width: 420, height: 810 });
  const editor = chat.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await editor.fill("Keep my Focus draft");
  await editor.press("ArrowLeft");
  const caret = () => editor.evaluate(() => document.getSelection()?.focusOffset);
  const offset = await caret();
  const activity = page.getByRole("dialog", { name: "Activity" });
  await openFromMore(chat, "Activity");
  await expect(activity).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(activity).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText("Keep my Focus draft");
  expect(await caret()).toBe(offset);
  await expect(chat.getByRole("button", { name: "Back to main chat" })).toBeInViewport();
  await expect(preview).toBeInViewport();
});

const shots = process.env.SHOTS;
if (shots) {
  for (const scheme of ["dark", "light"] as const) {
    test(`journal (${scheme})`, async ({ page }) => {
      await resetMock();
      await mockPost("ember?enabled=true&versions=2");
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1230, height: 1080 });
      await openApp(page);
      await page.getByTestId("sidebar-ember").click();
      const chat = page.getByTestId("ember-pane");
      const prompt = chat.getByTestId("prompt-rail-tick").nth(1);
      const capture = async (name: string) => {
        await page.mouse.move(0, 0);
        await chat.screenshot({ path: shots + "/" + name + "-" + scheme + ".png", animations: "disabled", scale: "css" });
      };
      await prompt.click();
      await expect(chat.getByTestId("thread-user").filter({ hasText: "Write the release notes" })).toBeInViewport();
      const image = chat.getByRole("img", { name: /Preview v2/ });
      await expect.poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalHeight)).toBeGreaterThan(0);
      await capture("journal");
      await openFromMore(chat, "Activity");
      const activity = page.getByRole("dialog", { name: "Activity" });
      await activity.getByRole("button", { name: /started 2 workers/ }).click();
      await capture("activity");
      await page.keyboard.press("Escape");
      await page.getByTestId("top-bar-sidebar-toggle").click();
      await page.setViewportSize({ width: 420, height: 910 });
      await prompt.click();
      await capture("narrow-journal");
      await openFromMore(chat, "Activity");
      await expect(activity).toBeInViewport({ ratio: 1 });
      await capture("narrow-activity");
      await page.keyboard.press("Escape");
      // Up at the prompt the list has not drawn the result, which is near the bottom.
      await chat.getByRole("button", { name: "Jump to bottom" }).click();
      await image.evaluate((img) => img.closest("section")?.scrollIntoView({ block: "start" }));
      const box = await image.boundingBox();
      if (!box) throw new Error("Missing saved screenshot");
      const pane = await chat.boundingBox();
      if (!pane) throw new Error("Missing chat pane");
      expect(box.x).toBeGreaterThanOrEqual(pane.x);
      expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width);
      expect(box.y + box.height).toBeLessThan(await chat.getByTestId("thread-composer").evaluate((el) => el.getBoundingClientRect().top));
      await capture("narrow-result");
    });
  }
}

// The saved capture's box is drawn with its size from the board (EmberTaskPicture) before its
// bytes come: the card's buttons are where they will stay, and a press that the capture lands
// under still opens Preview.
test("the card's buttons hold still as its saved capture arrives", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true&versions=2");
  await page.setViewportSize({ width: 1370, height: 980 });
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  await page.route(/GetVersionFile/, async (route) => { await held; await route.fallback(); });
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  const card = chat.getByRole("region", { name: "Add release notes for 0.20" });
  await card.scrollIntoViewIfNeeded();
  const button = card.getByRole("button", { name: "Open preview" });
  const capture = card.getByRole("button", { name: "Preview v2 · docs/release-notes/preview.png" });
  await expect(capture).toBeVisible();
  await expect(capture.getByRole("img")).toHaveCount(0);
  const before = await button.boundingBox();
  if (!before) throw new Error("no button");
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  release();
  await expect.poll(() => capture.getByRole("img").evaluate((img) => (img as HTMLImageElement).naturalHeight)).toBeGreaterThan(0);
  expect(await button.boundingBox()).toEqual(before);
  await page.mouse.up();
  await expect(chat.getByRole("complementary", { name: "Preview" }).getByRole("img", { name: /v2: docs/ })).toBeInViewport();
});
