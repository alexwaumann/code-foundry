import { expect, test, type Page } from "@playwright/test";
import { invocations, openAddProjectDialog, openApp, resetMock } from "./fixtures";
import { openRowThread } from "./shell-threads";

async function pick(page: Page, command: string) {
  await page.evaluate((data) => {
    const host = window as unknown as Window & { _wails: { dispatchWailsEvent(event: { name: string; data: string }): void } };
    host._wails.dispatchWailsEvent({ name: "app:run-command", data });
  }, command);
}

test("native menu events respect the top dialog while zoom remains available", async ({ page }) => {
  await resetMock();
  await openApp(page);
  await openRowThread(page, "s-3");
  await page.keyboard.press("Meta+Comma");
  const sheet = page.getByTestId("settings-sheet");
  await expect(sheet).toHaveAttribute("data-state", "open");
  await pick(page, "thread.archive");
  await pick(page, "view.zoom.in");
  await expect(page.locator("html")).toHaveAttribute("data-zoom", "110");
  await expect(sheet).toHaveAttribute("data-state", "open");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await openAddProjectDialog(page);
  await pick(page, "thread.new");
  await pick(page, "view.zoom.reset");
  await expect(page.locator("html")).toHaveAttribute("data-zoom", "100");
  await expect(page.locator('[role="dialog"][data-state="open"]')).toHaveCount(1);
  await expect(page.getByTestId("add-project-dialog")).toBeVisible();
  expect((await invocations()).filter((i) => i.name === "thread.archive")).toHaveLength(0);
});
