import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";
import { openFromMore } from "./emberMore";

/**
 * cmd+z for a change made in a dialog: Forget in Ember's memory panel. The toast takes the key
 * while that panel is the dialog on top, and draws ⌘Z only then; a dialog over it keeps the key.
 * The rule's cases (a dialog opened while the command ran, one shown again, a field typed in,
 * Escape): src/stores/putAwayUndo.test.ts and src/stores/undos.test.ts.
 */

test.beforeEach(async () => {
  await resetMock();
  await mockPost("ember?enabled=true");
});

const FACT = "Group release notes by feature.";
const undoToast = (page: Page): Locator => page.locator("[data-sonner-toast]").filter({ hasText: "Forgot a memory" });

/** Opens the memory panel and forgets FACT from it; returns the panel and the line's locator. */
async function forget(page: Page): Promise<{ memory: Locator; line: Locator }> {
  await openApp(page);
  const pane = page.getByTestId("ember-pane");
  await page.getByTestId("sidebar-ember").click();
  await openFromMore(pane, "Memory");
  const memory = page.getByRole("dialog", { name: "What Ember remembers" });
  const line = memory.getByTestId("ember-memory-entry").filter({ hasText: FACT });
  await line.getByRole("button", { name: "Forget" }).click();
  await expect(line).toHaveCount(0);
  return { memory, line };
}

test("Forget in Ember's memory panel: cmd+z brings the line back, and the panel stays open", async ({ page }) => {
  const { memory, line } = await forget(page);
  await expect(undoToast(page).getByRole("button", { name: /^Undo/ }).locator("[data-chord]")).toBeVisible();
  await page.keyboard.press("Meta+z");
  await expect(line).toBeVisible();
  await expect(memory).toBeVisible();
  await expect(undoToast(page)).toHaveCount(0);
});

test("a dialog over the memory panel keeps cmd+z, and gives it back as it closes", async ({ page }) => {
  const { memory, line } = await forget(page);
  const chord = undoToast(page).getByRole("button", { name: /^Undo/ }).locator("[data-chord]");
  await expect(chord).toBeVisible();
  // The app's own question, over the panel.
  await page.evaluate(`__cfModule("/src/stores/confirm.ts").then((m) => { void m.requestConfirm({ title: "Stop the turn?", message: "It is still working.", confirmLabel: "Stop" }); })`);
  const question = page.getByRole("alertdialog").or(page.getByRole("dialog", { name: "Stop the turn?" }));
  await expect(question).toBeVisible();
  await expect(chord).toBeHidden();
  await page.keyboard.press("Meta+z");
  await expect(undoToast(page)).toBeVisible();
  await expect(line).toHaveCount(0);
  // Escape is the question's: it closes, and the panel under it is on top again.
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  await expect(memory).toBeVisible();
  await expect(chord).toBeVisible();
  await page.keyboard.press("Meta+z");
  await expect(line).toBeVisible();
  await expect(memory).toBeVisible();
});
