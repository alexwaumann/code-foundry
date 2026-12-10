import { expect, test } from "@playwright/test";
import { openApp, resetMock } from "./fixtures";

/**
 * Settings › Memory (docs/notes/memory-page.md) against the mock's app memory
 * (mock/memory.ts): four entries, by s-1 "Refactor sidebar tree", by s-3 "Fix resize race",
 * from the user's terminal, and by s-gone "Usage page polish", which the mock no longer has.
 */

test.beforeEach(async () => {
  await resetMock();
});

// The list, an entry too long for threads, live updates, Forget, a stale list, Forget all, the empty state and the
// Remembered toast's link: unit-tested in src/components/memory/settings/RememberedSection.test.tsx,
// src/components/confirm/ConfirmDialog.test.tsx and src/stores/intents.test.ts.

// The hit's text, its keywords and the page it opens: src/components/settings/SettingsPage.test.tsx.
test("the settings search's Remembered hit scrolls the section into view", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await page.getByRole("searchbox", { name: "Search settings" }).fill("remembered");
  await page.getByTestId("settings-section-hit").filter({ hasText: "Memory › Remembered" }).click();
  await expect(page.locator('[data-section="remembered"]')).toBeInViewport();
});
