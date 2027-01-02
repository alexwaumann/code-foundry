import { expect, test, type Page } from "@playwright/test";
import { openApp, openProjectPage, originalProjectsViews, resetMock } from "./fixtures";

/**
 * Ignored files to include, in the GUI, for what only the whole app shows: the project
 * page's add field taking the keyboard inside the page's listbox (its keys stay the
 * field's), and the suggestions popover drawn over the page below the field and inside the
 * window. cmd+Enter in the finder through the real keymap is e2e/file-finder.spec.ts's. The
 * lists, restore, `none`, the errors, the suggestions' contents and which call runs with
 * which args are vitest's (src/components/includes/, src/lib/includePatterns.test.ts).
 */

const search = (page: Page) => page.getByTestId("project-search");
const addField = (page: Page) => search(page).getByTestId("include-add-input");

test.beforeEach(async () => {
  await resetMock();
  // The original Projects pages, which the app keeps one switch away while the user tries the built-in.
  await originalProjectsViews();
});

test("the project page's add field keeps its keys: arrows pick a suggestion, Enter adds it for this project, cmd+Enter for all", async ({ page }) => {
  await openApp(page);
  await openProjectPage(page, "repo-cf");
  await addField(page).click();
  const pop = page.getByTestId("include-suggestions");
  await expect(pop).toBeVisible();
  // Over the page, below the field (it keeps room below itself, though it is the page's last thing), inside the window.
  const field = await addField(page).boundingBox();
  const box = await pop.boundingBox();
  const size = page.viewportSize();
  if (!field || !box || !size) throw new Error("not laid out");
  expect(box.y).toBeGreaterThanOrEqual(field.y + field.height - 1);
  expect(box.y >= 0 && box.y + box.height <= size.height).toBe(true);
  await page.keyboard.type("scratch");
  await expect(pop.getByTestId("include-suggestion").first()).toHaveAttribute("data-path", "docs/scratch");
  await page.keyboard.press("ArrowDown");
  await expect(addField(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(search(page).locator('[data-testid="include-row"][data-pattern="docs/scratch/"]')).toHaveAttribute("data-scope", "project");

  await page.keyboard.type("*.log");
  await page.keyboard.press("Meta+Enter");
  await expect(search(page).locator('[data-testid="include-row"][data-pattern="*.log"]')).toHaveAttribute("data-scope", "all");
  await expect(addField(page)).toBeFocused();
  await expect(addField(page)).toHaveValue("");
});
