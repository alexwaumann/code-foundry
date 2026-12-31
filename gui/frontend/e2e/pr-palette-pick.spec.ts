import { expect, test, type Page } from "@playwright/test";
import { invocations, openApp, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openPrPageBeside } from "./prPages";

/**
 * The palette's Merge Pull Request…, Review Pull Request…, Comment on Pull Request… and Link Pull
 * Request to Thread… (pr.merge.pick, pr.review.pick, pr.comment.pick, thread.pr.link.pick),
 * only what needs the whole app: the daemon offers them with or without a pull request in front,
 * after the row of the one in front; the pick opens in place of the palette that ran the command,
 * and its pick opens the dialog; a link's opens Go to Thread as the next pick, with the keyboard in
 * it. The groups and the reasons are vitest
 * (components/palette/PrPick.test.tsx, LinkPick.test.tsx, lib/pr/palettePick.test.ts, components/pr/*Dialog.test.tsx);
 * the commands are Go's (internal/command/commands_view_pr_pick_test.go).
 */

const palette = (page: Page) => page.getByTestId("palette");
const field = (page: Page) => page.getByTestId("goto-input");
const verbRows = (page: Page, verb: string) => palette(page).locator(`[data-command="${verb}"], [data-command="${verb}.pick"]`);

test.beforeEach(async () => {
  await resetMock();
});

/** cmd+k and `typed`: the command list as the daemon gives it for what is in front. */
async function commands(page: Page, typed: string): Promise<void> {
  await page.keyboard.press("Meta+k");
  await expect(palette(page)).toHaveAttribute("data-mode", "commands");
  await page.keyboard.type(typed);
}

test("Merge Pull Request… with none in front: its pick, and Enter on a dimmed row opens the dialog", async ({ page }) => {
  await openApp(page);
  await commands(page, "merge");
  await expect(verbRows(page, "pr.merge")).toHaveText([/^Merge Pull Request…/]);
  await verbRows(page, "pr.merge").click();
  await expect(palette(page)).toHaveAttribute("data-mode", "pullrequests");
  await expect(page.getByTestId("goto-pick")).toHaveText("Merge a pull request");
  await expect(page.getByTestId("goto-group").first()).toHaveText("Ready to merge");
  await expect(field(page)).toBeFocused();
  // #145 is a draft: dimmed, and picked all the same.
  await page.keyboard.type("145");
  const draft = page.getByTestId("goto-row").first();
  await expect(draft).toHaveAttribute("data-key", "alexwaumann/code-foundry#145");
  await expect(draft.locator("[data-dimmed]")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  const dialog = page.getByTestId("pr-merge-dialog");
  await expect(page.getByTestId("pr-merge-dialog-repo")).toContainText("#145");
  await expect(page.getByTestId("pr-merge-dialog-reason")).toHaveText(/draft/i);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect((await invocations()).filter((i) => i.name === "pr.merge")).toEqual([]);
});

test("with #142 in front, its row first and the pick after it; Review Pull Request… picks one waiting for the user's review", async ({ page }) => {
  await threadsOpenAsTabs();
  await openPrPageBeside(page, 142);
  await commands(page, "merge");
  await expect(verbRows(page, "pr.merge")).toHaveText([/^Merge #142 “.+”/, /^Merge Pull Request…/]);
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
  await commands(page, "review");
  await expect(verbRows(page, "pr.review")).toHaveText([/^Review #142 “.+”/, /^Review Pull Request…/]);
  await verbRows(page, "pr.review").nth(1).click();
  await expect(page.getByTestId("goto-pick")).toHaveText("Review a pull request");
  await expect(page.getByTestId("goto-group").first()).toHaveText("Waiting for your review");
  const first = await page.getByTestId("goto-row").first().getAttribute("data-key");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pr-review-dialog")).toBeVisible();
  await expect(page.getByTestId("pr-review-dialog-repo")).toContainText(`#${String(first?.split("#")[1])}`);
});

test("with #142 in front, Comment on #142 first and the pick after it, whose Enter on a merged one opens the comment dialog", async ({ page }) => {
  await threadsOpenAsTabs();
  await openPrPageBeside(page, 142);
  await commands(page, "comment on");
  await expect(verbRows(page, "pr.comment")).toHaveText([/^Comment on #142 “.+”/, /^Comment on Pull Request…/]);
  await verbRows(page, "pr.comment").nth(1).click();
  await expect(page.getByTestId("goto-pick")).toHaveText("Comment on a pull request");
  await expect(field(page)).toBeFocused();
  await expect(page.getByTestId("goto-group").last()).toHaveText("Merged and closed");
  await page.keyboard.type("138");
  await expect(page.getByTestId("goto-row").first()).toHaveAttribute("data-key", "alexwaumann/code-foundry#138");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pr-comment-dialog-repo")).toContainText("#138");
  await expect(page.getByTestId("pr-comment-dialog-input")).toBeFocused();
});

test("with #142 in front, Link #142 to a Thread picks the thread with the keyboard in it; Link Pull Request to Thread… picks the pull request first", async ({ page }) => {
  await threadsOpenAsTabs();
  await openPrPageBeside(page, 142);
  await commands(page, "link");
  await expect(verbRows(page, "thread.pr.link")).toHaveText([/^Link #142 to a Thread/, /^Link Pull Request to Thread…/]);
  await verbRows(page, "thread.pr.link").first().click();
  await expect(palette(page)).toHaveAttribute("data-mode", "threads");
  await expect(page.getByTestId("goto-pick")).toHaveText("Link #142 to a thread");
  await expect(field(page)).toBeFocused();
  // s-4 and s-5 work on #142's branch, so they link it already: dimmed, with why.
  await expect(page.locator('[data-testid="goto-row"][data-key="s-4"] [data-dimmed]')).toHaveCount(1);
  await page.keyboard.type("Refactor sidebar");
  await expect(page.getByTestId("goto-row").first()).toHaveAttribute("data-key", "s-1");
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Pull request linked" })).toContainText("#142 is linked to “Refactor sidebar tree”.");
  expect((await invocations()).filter((i) => i.name === "thread.pr.link").map((i) => i.args)).toMatchObject([{ repo: "alexwaumann/code-foundry", number: "142", thread: "s-1" }]);

  await commands(page, "link");
  await verbRows(page, "thread.pr.link").nth(1).click();
  await expect(page.getByTestId("goto-pick")).toHaveText("Link a pull request to a thread");
  await page.keyboard.type("145");
  await expect(page.getByTestId("goto-row").first()).toHaveAttribute("data-key", "alexwaumann/code-foundry#145");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("goto-pick")).toHaveText("Link #145 to a thread");
  await expect(field(page)).toBeFocused();
  // s-3 works on #145's branch, so it links it already: dimmed, with why.
  const linked = page.locator('[data-testid="goto-row"][data-key="s-3"]');
  await expect(linked.locator("[data-dimmed]")).toHaveCount(1);
  await expect(linked.getByTestId("goto-row-meta")).toContainText("Linked");
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
  expect((await invocations()).filter((i) => i.name === "thread.pr.link")).toHaveLength(1);
});
