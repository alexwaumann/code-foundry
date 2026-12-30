import { expect, test, type Page } from "@playwright/test";
import { invocations, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openPrPageBeside } from "./prPages";

/**
 * The app's comment dialog (pr.comment with ask) from the pull request page's ⋯ menu, only what
 * needs a real browser: Write and Preview keep the text, the cursor and the undo history of a real
 * textarea, and cmd+Enter posts from Preview too. What the dialog says, its drafts, refusals and a
 * caller's ask are vitest (components/pr/CommentDialog.test.tsx); the palette's rows and pick, and
 * the box taking the keyboard from the palette, are pr-palette-pick.spec.ts.
 */

const dialog = (page: Page) => page.getByTestId("pr-comment-dialog");
const input = (page: Page) => page.getByTestId("pr-comment-dialog-input");
const cursor = (page: Page) => input(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]);

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

test("Comment on #139 from its page: Preview keeps the text, the cursor and undo, and cmd+Enter from Preview posts it", async ({ page }) => {
  const frame = await openPrPageBeside(page, 139);
  await frame.getByRole("button", { name: "Pull request actions" }).click();
  await frame.getByRole("menuitem", { name: "Comment" }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(page.getByTestId("pr-comment-dialog-repo")).toContainText("#139");
  // The closing menu gives its button the focus back, which here takes the keyboard from the
  // dialog: the window lets a page's focus() do that only after Tab (browserPageViews.ts).
  await input(page).click();
  await page.keyboard.type("Rename the flag");
  await page.keyboard.press("Enter");
  await page.keyboard.type("before **it ships**");
  const text = "Rename the flag\nbefore **it ships**";
  // The cursor after "Rename " (cmd+Up: the start of the text, where Home only scrolls on a Mac).
  await page.keyboard.press("Meta+ArrowUp");
  for (let i = 0; i < "Rename ".length; i++) await page.keyboard.press("ArrowRight");
  expect(await cursor(page)).toEqual([7, 7]);

  await page.getByTestId("pr-comment-dialog-preview").click();
  const shown = page.getByTestId("pr-comment-dialog-preview-body");
  await expect(shown.locator("strong")).toHaveText("it ships");
  await expect(input(page)).toBeHidden();

  await page.getByTestId("pr-comment-dialog-write").click();
  await expect(shown).toHaveCount(0);
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue(text);
  expect(await cursor(page)).toEqual([7, 7]);
  // The typing from before Preview still undoes and redoes: the box is the same one.
  await page.keyboard.press("Meta+z");
  await expect(input(page)).not.toHaveValue(text);
  await page.keyboard.press("Meta+Shift+z");
  await expect(input(page)).toHaveValue(text);

  await page.getByTestId("pr-comment-dialog-preview").click();
  await expect(page.getByTestId("pr-comment-dialog-preview")).toBeFocused();
  // A page's request arms its answer once the keys have rested (useArmed).
  await expect(page.getByTestId("pr-comment-dialog-confirm")).toBeEnabled();
  await page.keyboard.press("Meta+Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator("[data-sonner-toast]", { hasText: "Commented on #139" })).toBeVisible();
  await expect(frame.locator(".discussion")).toContainText("Rename the flag");
  // The page's call, which leaves the text to the dialog (ask), and the dialog's own, which answers it.
  const comments = (await invocations()).filter((i) => i.name === "pr.comment");
  expect(comments.map((i) => [!!i.ask, i.args.body])).toEqual([[true, undefined], [false, text]]);
});
