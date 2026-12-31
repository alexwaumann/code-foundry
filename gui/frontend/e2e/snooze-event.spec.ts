import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock, row } from "./fixtures";

/**
 * Snoozing a thread until an event, what only the browser shows: the row's menu reaching Until
 * event's submenu, then More events taking the keyboard, a typed filter and Enter snoozing until the
 * event, the row moving to Snoozed with its label. The submenu's contents, the fill rule, the filter,
 * the settings section and the row's words are vitest's (src/lib/snoozeEvents.test.ts,
 * src/components/snooze/UntilEventMenu.test.tsx,
 * src/components/settings/SnoozeEventsSettings.test.tsx, src/components/sidebar/SidebarRow.test.tsx).
 * The thread: the thread info card's ws9 fixture (s-ti-ws), with open pull requests #1088,
 * #412, #58 and #57 (checks done on #57 and #412).
 */

const THREAD = "s-ti-ws";

test.beforeEach(async () => {
  await resetMock();
});

async function setup(page: Page): Promise<void> {
  await openApp(page);
  await mockPost("thread-info?scenario=ws9");
  await expect(row(page, `s:${THREAD}`)).toBeVisible();
}

/** The row's menu, Snooze, then Until event's submenu. */
async function openUntilEvent(page: Page): Promise<void> {
  await row(page, `s:${THREAD}`).click({ button: "right" });
  await page.getByTestId("menu-snooze").hover();
  await page.getByTestId("snooze-until-event").hover();
  await expect(page.getByTestId("snooze-events")).toBeVisible();
}

test("More events: the filter has the keyboard, typing narrows, Enter snoozes until the event", async ({ page }) => {
  await setup(page);
  await openUntilEvent(page);
  await page.getByTestId("snooze-more-events").click();
  const dialog = page.getByTestId("snooze-event-dialog");
  const filter = dialog.getByTestId("goto-input");
  await expect(filter).toBeFocused();
  await page.keyboard.type("1088 merged");
  await expect(dialog.getByTestId("goto-row")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  // Every snooze's Undo toast sits in the bottom-left corner over the Snoozed header
  // (stores/putAwayUndo.ts) and stays while the pointer is on it: closed first.
  const undo = page.locator("[data-sonner-toast]").filter({ hasText: "Undo" });
  await undo.locator("[data-close-button]").click();
  await expect(undo).toHaveCount(0);
  await page.getByTestId("snoozed-header").click();
  await expect(row(page, `s:${THREAD}`)).toHaveAttribute("data-section", "snoozed");
  await expect(row(page, `s:${THREAD}`).getByTestId("row-snooze-event")).toHaveText("#1088 merged");
});
