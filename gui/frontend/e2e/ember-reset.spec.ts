import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

async function settings(page: Page) {
  await page.keyboard.press("Meta+,");
  await page.getByTestId("settings-nav-ember").click();
  await page.getByTestId("ember-reset-review").click();
  return page.getByTestId("ember-reset-dialog");
}

test("a reset leaves a clean composer and an empty chat, with no copy of the old one, across reload", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true&followups=upcoming");
  await openApp(page);
  const sidebar = page.getByTestId("sidebar-ember");
  await sidebar.click();
  const pane = page.getByTestId("ember-pane");
  const editor = pane.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await expect(pane.getByTestId("ember-follow-up-clock")).toBeVisible();
  await expect(pane.getByTestId("thread-text").first()).toBeVisible();
  await editor.fill("Draft from the previous conversation");
  const dialog = await settings(page);
  await expect(dialog).toHaveAttribute("data-step", "confirm");
  await dialog.getByTestId("ember-reset-phrase").fill("RESET");
  await dialog.getByTestId("ember-reset-confirm").click();
  // Done is a message, not another dialog: the question closes and the toast opens Ember.
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Open Ember" }).click();
  await expect(editor).toBeVisible();
  await expect(editor).toHaveText("");
  await expect(pane.getByTestId("ember-follow-up-clock")).toHaveCount(0);
  await expect(pane.getByTestId("ember-empty")).toBeVisible();
  await expect(pane.getByTestId("thread-text")).toHaveCount(0);
  await editor.fill("Fresh draft");
  await expect(editor).toHaveText("Fresh draft");
  await page.reload();
  await sidebar.click();
  await expect(editor).not.toContainText("Draft from the previous conversation");
  await expect(pane.getByTestId("ember-empty")).toBeVisible();
  await expect(pane.getByTestId("thread-text")).toHaveCount(0);
});

test("a live Ember review cannot stop work and Cancel returns to the same chat", async ({ page }) => {
  await resetMock();
  await mockPost("ember?enabled=true&live=true");
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  const pane = page.getByTestId("ember-pane");
  await expect(pane.getByTestId("thread-text").first()).toBeVisible();
  const dialog = await settings(page);
  await expect(dialog).toHaveAttribute("data-step", "blocked");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(pane.getByTestId("thread-text").first()).toBeVisible();
});
