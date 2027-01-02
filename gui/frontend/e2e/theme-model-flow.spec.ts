import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock, row } from "./fixtures";

/**
 * Asking the model for a theme. The mock's scripted thread in its "theme" state
 * (mock/thread.ts) made and applied the seeded Ocean Dusk (dark, from Catppuccin Mocha, one
 * pin) and shows its card, Undo back to Catppuccin Mocha; the dark slot is on Ocean Dusk.
 * POST /__mock/themes/card is theme save run from a thread (the card, its undo and the toast).
 */

test.beforeEach(async () => {
  await resetMock();
});

const card = (page: Page) => page.getByTestId("thread-theme-card");

async function openThemes(page: Page) {
  await page.keyboard.press("Meta+Comma");
  await page.getByTestId("settings-nav-appearance").click();
  await page.getByTestId("choose-theme-dark").click();
  await expect(page.getByTestId("themes-page")).toBeVisible();
}

// The card's name, origin, applied badge, nine swatches, summary, Undo → Undone (undo.run) and
// Edit (theme.open): src/components/thread/ThemeCard.test.tsx.
test("the theme card's canvas swatch paints the file's colour; the window follows the slot, and Undo", async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 900 });
  await mockPost("thread?state=theme");
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(card(page)).toBeVisible();
  // The canvas swatch is the file's canvas, not the window's.
  await expect(card(page).getByTestId("thread-theme-swatches").locator("span").first()).toHaveCSS("background-color", "rgb(11, 20, 28)");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "ocean-dusk");
  await card(page).getByTestId("thread-theme-undo").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "catppuccin-mocha");
});

// The toast's Edit, and no toast over the Themes page: src/stores/intents.test.ts ("notify"); no toast for
// a save not applied: the daemon's (internal/command/commands_theme_card_test.go).

// The call, the page closing, a failure and the unsaved-edits confirm: src/components/themes/ThemesPage.test.tsx ("Ask the model");
// the draft the text makes, once: src/shell/composerDrafts.test.ts. What stays: the composer showing it, the keyboard at its end, and the send.
test("Ask the model: a No project composer filled in to ask, the keyboard at its end; Enter starts the thread", async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 900 });
  await openApp(page);
  await openThemes(page);
  await page.getByTestId("themes-ask").click();
  await expect(page.getByTestId("themes-page")).toHaveCount(0);
  const ask = "Make a color theme for Code Foundry and apply it: ";
  const prompt = page.getByTestId("composer-prompt");
  await expect(prompt).toHaveAttribute("data-value", ask);
  await expect(page.getByTestId("composer-project-name")).toHaveText("No project");
  await page.keyboard.type("a tide pool at night, teal accent");
  await expect(prompt).toHaveAttribute("data-value", `${ask}a tide pool at night, teal accent`);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("thread-pane")).toBeVisible();
});

// The save modal's Also make a light one: unit-tested in src/components/themes/ThemesPage.test.tsx.
// Apply (the slot set, the badge instead): src/components/thread/ThemeCard.test.tsx.
// theme.save from a thread printing the contrast check, theme.list reading it again, and which saves toast: internal/command/commands_theme_check_test.go and commands_theme_card_test.go.
// The Undo rules: src/components/thread/ThemeCard.test.tsx, src/stores/themeCards.test.ts and the daemon's
// (internal/command/commands_theme_undo_test.go, internal/store/usertheme/undo_test.go).
