import { expect, test, type Page } from "@playwright/test";
import { mockPost, originalPrViews, resetMock } from "./fixtures";
import { openPrBesidePage, PR_PANE, SLUG } from "./shell-pages";

/**
 * The pull request page's review rows: screenshots only. Routing, labels, lines and which
 * command each button runs are tested in vitest (src/lib/pr/reviewRouting.test.ts,
 * PrTasks.test.tsx, readiness.test.ts). SHOTS=<dir> saves the pull request's pane with
 * #139's "Your review is requested" row in each state (no review thread; Refactor sidebar
 * tree reviewed an older head; it reviewed this head, then is reviewing it), the menu of the
 * second, and gp#14's "Changed since your review", in both schemes (WebKit, 1280x800 at 2x).
 */

const HEAD = "139".padEnd(40, "0");
const OLD = "9f8e7d6".padEnd(40, "0");
const GP = "alexwaumann/ghostty-playground";

test.beforeEach(async () => {
  await resetMock();
  await originalPrViews();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`review row shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const pane = (page: Page) => page.locator(`[data-pane-id="${PR_PANE}"]`);
    const row = (page: Page, id: string) => page.locator(`[data-testid="pr-ready-row"][data-row="${id}"]`);
    const shot = async (page: Page, name: string) => {
      await page.waitForTimeout(400);
      await pane(page).screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });
    };
    const review = (sha: string) => mockPost(`link-pr?thread=s-1&slug=${SLUG}&number=139&review=${sha}`);

    test("#139's review row in each state", async ({ page }) => {
      await openPrBesidePage(page, 139);
      await expect(row(page, "review-request")).toBeVisible();
      await shot(page, "review-a-none");

      await review(OLD);
      await expect(page.getByTestId("pr-task-review")).toHaveText(/Re-review|Review in/);
      await shot(page, "review-b-changed");
      await page.getByTestId("pr-task-review-menu-button").click();
      await expect(page.getByTestId("pr-task-review-menu")).toBeVisible();
      await shot(page, "review-b-menu");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("pr-task-review-menu")).toBeHidden();
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur();
      });

      await review(HEAD);
      // s-1 (held by resetMock) is busy: idle first for "reviewed".
      await mockPost("thread/status?id=s-1&status=idle");
      await shot(page, "review-c-reviewed");
      await mockPost("thread/status?id=s-1&status=busy");
      await shot(page, "review-c-reviewing");
    });

    test("gp#14's Changed since your review", async ({ page }) => {
      await openPrBesidePage(page, 139);
      await page.evaluate(`__cfModule("/src/stores/prPanel.ts").then((m) => m.openPullRequestInPanel({ slug: "${GP}", number: 14 }, "pane:${PR_PANE}"))`);
      await expect(page.getByTestId("pr-surface")).toHaveAttribute("data-pr", `${GP}#14`);
      await expect(page.getByTestId("pr-readiness")).toBeVisible();
      await shot(page, "review-stale-none");
      await mockPost(`link-pr?thread=s-1&slug=${GP}&number=14&review=${"14a".padEnd(40, "0")}`);
      await shot(page, "review-stale-changed");
    });
  });
}
