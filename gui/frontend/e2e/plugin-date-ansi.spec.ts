import { expect, test, type Page } from "@playwright/test";
import { openHelloDemo, resetMock } from "./fixtures";

/**
 * The date field's popover in a real browser (docs/notes/plugin-date-ansi.md): the keyboard
 * reaches the calendar, Enter on a day picks it (the browser's button activation) and the
 * focus goes back to the field, as it does on Escape. The calendar's days, keys, picks and
 * bounds are src/components/plugin/DateControl.test.tsx's; the coloured log's spans are
 * logAnsi.test.tsx's.
 */

const surface = (page: Page) => page.getByTestId("plugin-surface");
const tab = (page: Page, key: string) => surface(page).locator(`[data-testid="plugin-tab"][data-key="${key}"]`);
const due = (page: Page) => surface(page).locator('[data-testid="plugin-date"][data-name="due"]');
const popover = (page: Page) => page.getByTestId("plugin-date-popover");
const focusedDay = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("data-day") ?? null);

test.beforeEach(async () => {
  await resetMock();
});

test("the date field: the keyboard opens the calendar on today, Enter picks a day, Escape closes, the focus comes back", async ({ page }) => {
  await openHelloDemo(page);
  await tab(page, "form").click();
  await expect(due(page)).toHaveText(/No due date/);
  const today = await page.evaluate(() => {
    const d = new Date();
    return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  await due(page).focus();
  await page.keyboard.press("Enter");
  await expect(popover(page)).toBeVisible();
  await expect.poll(() => focusedDay(page)).toBe(today);
  await page.keyboard.press("ArrowDown");
  const weekOn = await focusedDay(page);
  expect(weekOn).not.toBe(today);
  await page.keyboard.press("Enter");
  await expect(popover(page)).toBeHidden();
  await expect(due(page)).toHaveAttribute("data-value", weekOn ?? "");
  await expect(due(page)).toBeFocused();
  // Space opens it again on the picked day; Escape closes and leaves the field as it was.
  await page.keyboard.press("Space");
  await expect.poll(() => focusedDay(page)).toBe(weekOn);
  await page.keyboard.press("Escape");
  await expect(popover(page)).toBeHidden();
  await expect(due(page)).toBeFocused();
  await expect(due(page)).toHaveAttribute("data-value", weekOn ?? "");
});
