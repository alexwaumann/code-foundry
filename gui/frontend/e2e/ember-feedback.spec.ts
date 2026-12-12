import { expect, test, type Page, type Locator } from "@playwright/test";
import { previewImage } from "../mock/emberVersions";
import { CF, mockPost, mockUrl, openApp, resetMock } from "./fixtures";

async function openPreview(page: Page) {
  await resetMock();
  await mockPost("ember?enabled=true&versions=2");
  await page.setViewportSize({ width: 1370, height: 980 });
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const chat = page.getByTestId("ember-pane");
  const card = chat.getByRole("region", { name: "Add release notes for 0.20" });
  await chat.getByRole("button", { name: "Go to result for Add release notes for 0.20" }).last().click();
  await card.getByRole("button", { name: "Open preview" }).click();
  const panel = chat.getByRole("complementary", { name: "Preview" });
  const image = panel.getByRole("img", { name: /v2: docs/ });
  await expect(image).toBeInViewport();
  return { chat, card, panel, image };
}

const shots = process.env.SHOTS;
async function shot(chat: Locator, name: string) {
  if (shots) await chat.screenshot({ path: shots + "/" + name + ".png", animations: "disabled", scale: "css" });
}

async function annotate(page: Page, panel: Locator) {
  const pin = panel.getByRole("button", { name: "Pin comment on screenshot" });
  await expect(pin).toBeVisible();
  const box = await pin.boundingBox();
  if (!box) throw new Error("Missing screenshot");
  await page.mouse.move(box.x + 0.71 * box.width, box.y + 0.44 * box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + 0.9 * box.width, box.y + 0.86 * box.height, { steps: 8 });
  await page.mouse.up();
  const note = panel.getByRole("textbox", { name: "Comment" });
  await expect(note).toBeFocused();
  await note.fill("Align the links with the right edge of the divider.");
  await note.press("Meta+Enter");
  await pin.focus();
  await pin.press("ArrowLeft");
  await pin.press("Enter");
  await expect(note).toBeFocused();
  await note.fill("Give the heading more room above this list.");
  await panel.getByRole("button", { name: "Add comment" }).click();
}

test("a region and keyboard pin stay with the saved screenshot through navigation, sending and comparison", async ({ page }) => {
  const { chat, panel, card } = await openPreview(page);
  const main = chat.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await main.fill("Another request for later");
  await chat.getByRole("button", { name: /^Focus on Release notes/ }).click();
  await main.fill("A follow-up in Focus");
  await annotate(page, panel);
  await panel.getByRole("button", { name: "Show comment 1" }).click();
  await expect(panel.getByRole("button", { name: /preview.png .*×/ })).toBeFocused();
  await panel.getByRole("button", { name: "Close preview" }).click();
  await card.getByRole("button", { name: "Open preview" }).click();
  await expect(main).toHaveText("Another request for later");
  await panel.getByRole("button", { name: "Request changes" }).click();
  await expect(card.getByTestId("ember-review-status")).toContainText("Changes requested");
  await expect(panel.getByText("Open", { exact: true })).toHaveCount(2);
  await chat.getByRole("button", { name: /^Focus on Release notes/ }).click();
  await expect(main).toHaveText("A follow-up in Focus");
  await mockPost("thread/stream?id=s-resident-ember&text=I%20aligned%20the%20links.");
  await mockPost("thread/finish?id=s-resident-ember&rest=");
  const seeded = await fetch(mockUrl + "/__mock/compare/fixture", {
    method: "POST",
    body: JSON.stringify({ path: CF + "/docs/release-notes/preview.png",
      base: Buffer.from(previewImage(0)).toString("base64"), working: Buffer.from(previewImage(3)).toString("base64") }),
  });
  expect(seeded.ok).toBe(true);
  await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.done", { id:"t-1a2b3c4d", outcome:"Aligned the links with the divider. The heading spacing is unchanged." }, {quiet:true}))`);
  await panel.getByRole("button", { name: "Compare v2 & v3" }).click();
  await expect(panel.getByRole("img")).toHaveCount(2);
  await panel.getByRole("button", { name: "Mark addressed" }).first().click();
  await expect(panel.getByText("Open", { exact: true })).toHaveCount(1);
  await expect(panel.getByText("Addressed in v3")).toBeVisible();
  await shot(chat, "compare-dark");
  await panel.getByRole("button", { name: "Reopen" }).click();
  await expect(panel.getByText("Open", { exact: true })).toHaveCount(2);
});

test("select outcome text and drag the saved diff gutter, then edit at phone width", async ({ page }) => {
  const { chat, panel } = await openPreview(page);
  const text = panel.getByText(/^Grouped the notes/);
  await text.dblclick({ position: { x: 15, y: 8 } });
  await panel.getByRole("button", { name: "Comment on selection" }).click();
  const comment = panel.getByRole("textbox", { name: "Comment" });
  await comment.fill("Name the groups here.");
  await comment.press("Meta+Enter");
  await panel.getByRole("combobox", { name: "Saved file" }).click();
  await page.getByRole("option", { name: /0\.20\.md/ }).click();
  const gutter = panel.getByTestId("diff-code");
  const from = gutter.locator('[data-column-number="5"]');
  const to = gutter.locator('[data-column-number="6"]');
  await from.dragTo(to);
  await expect(comment).toBeFocused();
  await expect(panel.getByText(/0\.20\.md · L5–6/)).toBeVisible();
  await comment.fill("Add a short example for each feature.");
  await shot(chat, "lines-dark");
  await page.getByTestId("top-bar-sidebar-toggle").click();
  await page.setViewportSize({ width: 420, height: 760 });
  await expect(comment).toBeInViewport();
  await panel.getByRole("button", { name: "Add comment" }).click();
  await panel.getByRole("button", { name: "Edit comment 1" }).click();
  await expect(comment).toBeFocused();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot(chat, "narrow-dark");
});

test("a keyboard-only selection and comment are recoverable after the result changes mid-upload", async ({ page }) => {
  const { panel } = await openPreview(page);
  await panel.getByRole("button", { name: "Comment on outcome" }).press("Enter");
  const outcome = panel.getByRole("textbox", { name: "Select outcome text" });
  await expect(outcome).toBeFocused();
  await page.keyboard.press("Shift+ArrowRight");
  await expect(panel.getByRole("button", { name: "Comment on selection" })).toBeVisible();
  await page.keyboard.press("Enter");
  const note = panel.getByRole("textbox", { name: "Comment" });
  await note.fill("Keep this phrasing.");
  await note.press("Meta+Enter");
  const pin = panel.getByRole("button", { name: "Pin comment on screenshot" });
  await pin.press("Shift+ArrowRight");
  await pin.press("Shift+ArrowDown");
  await pin.press("Space");
  await note.fill("More space between these.");
  await note.press("Meta+Enter");
  await mockPost("attachments/hold?on=true");
  try {
    const staged = page.waitForRequest((request) => request.url().endsWith("/StageAttachment"));
    await panel.getByRole("button", { name: "Request changes" }).click();
    await staged;
    await page.evaluate(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.done", { id:"t-1a2b3c4d", outcome:"Revised before the upload finished." }, {quiet:true}))`);
    await expect(panel.getByRole("button", { name: "Approve v3" })).toBeVisible();
  } finally {
    await mockPost("attachments/hold?on=false");
  }
  await panel.getByText(/Unsent feedback on v2/).click();
  await expect(panel.getByText("More space between these.")).toBeVisible();
});

if (shots) {
  for (const scheme of ["dark", "light"] as const) {
    test(`comments (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const { chat, panel } = await openPreview(page);
      await annotate(page, panel);
      await page.mouse.move(0, 0);
      await shot(chat, "after-" + scheme);
      await page.getByTestId("top-bar-sidebar-toggle").click();
      await page.setViewportSize({ width: 420, height: 760 });
      await panel.getByRole("button", { name: "Edit comment 1" }).click();
      await expect(panel.getByRole("textbox", { name: "Comment" })).toBeInViewport();
      await shot(chat, "pin-narrow-" + scheme);
    });
  }
}

test("taking back a queued review restores its own editor, leaving the resident draft alone", async ({ page }) => {
  const { chat, panel, card } = await openPreview(page);
  const main = chat.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await main.fill("Start a separate conversation");
  await main.press("Enter");
  await mockPost("thread/steer?do=hold");
  await main.fill("Keep this draft");
  const pin = panel.getByRole("button", { name: "Pin comment on screenshot" });
  await pin.click();
  const comment = panel.getByRole("textbox", { name: "Comment" });
  await comment.fill("Use the shorter heading.");
  await comment.press("Meta+Enter");
  await panel.getByRole("button", { name: "Send as feedback only" }).click();
  await expect(card.getByTestId("ember-review-status")).toContainText("Review queued");
  await card.getByTestId("ember-review-status").click();
  await chat.getByRole("button", { name: "Restore feedback" }).click();
  await expect(main).toHaveText("Keep this draft");
  await panel.getByRole("button", { name: "Edit comment 1" }).click();
  await expect(comment).toHaveValue("Use the shorter heading.");
});
