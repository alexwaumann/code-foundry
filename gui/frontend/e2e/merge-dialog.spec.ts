import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { invocations, invoked, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openPrPageBeside, prRef } from "./prPages";

/**
 * The app's merge dialog from the palette's Merge #N, only what needs the whole app: the window
 * says which pull request is in front, the daemon titles the row for it, and real keys reach the
 * dialog. The Enter that picked the row, held down, merges nothing; once the confirm is on,
 * cmd+Enter merges. What the dialog says of each pull request, its refusals and a push while it is
 * open are vitest (components/pr/MergeDialog.test.tsx, lib/pr/merge.test.ts); the frame's keys are
 * components/ui/dialog.test.tsx.
 */

const palette = (page: Page) => page.getByTestId("palette");
const dialog = (page: Page) => page.getByTestId("pr-merge-dialog");
const confirm = (page: Page) => page.getByTestId("pr-merge-dialog-confirm");
const merges = async () => (await invocations()).filter((i) => i.name === "pr.merge");

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

/** cmd+k on pull request n's tab, "merge" typed: the row for it, then Enter on it, held down until `release`. */
async function mergeFromPalette(page: Page, n: number, title: RegExp, release = true): Promise<FrameLocator> {
  const frame = await openPrPageBeside(page, n);
  await expect(prRef(frame)).toContainText(`#${String(n)}`);
  await page.keyboard.press("Meta+k");
  await expect(palette(page)).toHaveAttribute("data-mode", "commands");
  await page.keyboard.type("merge");
  const row = palette(page).locator('[data-command="pr.merge"]');
  await expect(row).toHaveText(title);
  await expect(row).toHaveAttribute("aria-selected", "true");
  await page.keyboard.down("Enter");
  await expect(palette(page)).toHaveCount(0);
  await expect(dialog(page)).toBeVisible();
  if (release) await page.keyboard.up("Enter");
  return frame;
}

test("Merge #142 from the palette: the Enter that picked it, held down, merges nothing; once on, cmd+Enter merges and the page says merged", async ({ page }) => {
  const frame = await mergeFromPalette(page, 142, /^Merge #142 “.+”/, false);
  // No field to type in: the dialog has the keyboard, and no button does.
  await expect(dialog(page)).toBeFocused();
  // Held down, it repeats on the dialog, whose confirm stays off while a key is down.
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await expect(dialog(page)).toBeVisible();
  await expect(confirm(page)).toHaveAttribute("aria-disabled", "true");
  expect(await merges()).toEqual([]);
  await page.keyboard.up("Enter");
  await expect(confirm(page)).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Meta+Enter");
  await expect(dialog(page)).toHaveCount(0);
  const inv = await invoked("pr.merge");
  expect(inv.args).toMatchObject({ number: "142", method: "squash", "delete-branch": "true" });
  expect(inv.args.head).toMatch(/^[0-9a-f]{40}$/);
  expect(inv.args.auto).toBeUndefined();
  expect(inv.confirmed).toBe(true);
  await expect(page.locator("[data-sonner-toast]", { hasText: "Merged #142" })).toBeVisible();
  await expect(frame.locator(".review-header .status")).toContainText("Merged");
});

test("Merge #162 (behind) from the palette: the daemon's reason, and Merge when ready turns auto-merge on", async ({ page }) => {
  await mergeFromPalette(page, 162, /^Merge #162 “.+”/);
  await expect(page.getByTestId("pr-merge-dialog-reason")).toHaveText(/^Behind main/);
  await expect(confirm(page)).toHaveText("Merge when ready");
  await expect(confirm(page)).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Meta+Enter");
  await expect(dialog(page)).toHaveCount(0);
  const inv = await invoked("pr.merge");
  expect(inv.args).toMatchObject({ number: "162", auto: "true", "delete-branch": "false" });
  await expect(page.locator("[data-sonner-toast]", { hasText: "#162 merges when it is ready" })).toBeVisible();
});
