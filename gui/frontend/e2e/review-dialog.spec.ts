import { expect, test, type Page } from "@playwright/test";
import { invocations, invoked, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openPrPageBeside, prRef } from "./prPages";
import { paneOf } from "./shell";
import { PR_PANE } from "./shell-pages";

/**
 * The app's review dialog from the palette's Review #N, only what needs the whole app: the window
 * says which pull request is in front, the daemon titles the row for it, the box takes the
 * keyboard from the palette, Open diff opens the pull request's diff tab beside it, and a real
 * cmd+Enter sends. What the dialog says of each pull request, its refusals and a push while it
 * is open are vitest (components/pr/ReviewDialog.test.tsx, lib/pr/review.test.ts).
 */

const palette = (page: Page) => page.getByTestId("palette");
const dialog = (page: Page) => page.getByTestId("pr-review-dialog");
const input = (page: Page) => page.getByTestId("pr-review-dialog-input");
const reviews = async () => (await invocations()).filter((i) => i.name === "pr.review");

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

/** cmd+k, "review" typed: the row for the pull request in front, then Enter on it. */
async function reviewFromPalette(page: Page, title: RegExp): Promise<void> {
  await page.keyboard.press("Meta+k");
  await expect(palette(page)).toHaveAttribute("data-mode", "commands");
  await page.keyboard.type("review");
  const row = palette(page).locator('[data-command="pr.review"]');
  await expect(row).toHaveText(title);
  await expect(row).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  await expect(dialog(page)).toBeVisible();
}

test("Review #139 from the palette: the box has the keyboard, Open diff opens its diff beside it and keeps the text, and cmd+Enter approves", async ({ page }) => {
  const frame = await openPrPageBeside(page, 139);
  await expect(prRef(frame)).toContainText("#139");
  await reviewFromPalette(page, /^Review #139 “.+”/);
  await expect(input(page)).toBeFocused();
  await expect(dialog(page)).toHaveAttribute("data-verdict", "approve");
  await page.keyboard.type("Looks right so far");

  await page.getByTestId("pr-review-dialog-diff").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(paneOf(page, PR_PANE).locator('[data-testid="shell-tab"][data-kind="prdiff"][data-active]')).toHaveCount(1);
  expect((await invoked("diff.open")).args).toMatchObject({ repo: "alexwaumann/code-foundry", number: "139" });
  expect(await reviews()).toEqual([]);

  // From the diff, the same pull request is in front, and the dialog has the text it had.
  await reviewFromPalette(page, /^Review #139 “.+”/);
  await expect(input(page)).toHaveValue("Looks right so far");
  await expect(input(page)).toBeFocused();
  await page.keyboard.press("Meta+Enter");
  await expect(dialog(page)).toHaveCount(0);
  const inv = await invoked("pr.review");
  expect(inv.args).toMatchObject({ number: "139", verdict: "approve", body: "Looks right so far" });
  expect(inv.args.head).toMatch(/^[0-9a-f]{40}$/);
  expect(inv.confirmed).toBe(true);
  await expect(page.locator("[data-sonner-toast]", { hasText: "Approved #139" })).toBeVisible();
});
