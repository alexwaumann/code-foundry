import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { mockPost, resetMock, threadsOpenAsTabs } from "./fixtures";
import { paneNode } from "./shell";
import { openLayout, PRS_TAB, prTab } from "./shell-pages";
import { choosePreview, previewIn } from "./prPreview";

/**
 * The pull requests preview beside the original, for the states that PR 4 of the move to built-in
 * plugins changed: screenshots only. SHOTS=<dir> saves each state of each view in both schemes
 * (WebKit, 1280x800 at 2x), as <state>-<original|preview>-<scheme>.png.
 */

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

type View = "original" | "preview";
/** Where a view's elements are: the app's own document, or the preview's frame. */
type Scope = Pick<FrameLocator, "locator" | "getByText" | "getByRole">;
const views: readonly View[] = ["original", "preview"];

for (const scheme of ["dark", "light"] as const) {
  test.describe(`pull requests preview shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = async (page: Page, name: string, view: View) => {
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${view}-${scheme}.png` });
    };
    /** The view's page: the app's own document, or the preview's frame. */
    const open = async (page: Page, view: View, tab: ReturnType<typeof prTab>): Promise<Scope> => {
      if (view === "preview") await choosePreview(page);
      await openLayout(page, paneNode("p-1", [tab]), "p-1");
      return view === "preview" ? previewIn(page, "p-1") : page;
    };

    for (const view of views) {
      test(`list loading: ${view}`, async ({ page }) => {
        await mockPost("gh/dashboard-cold");
        const v = await open(page, view, PRS_TAB);
        await expect(v.locator(view === "preview" ? ".board.loading" : '[data-testid="prs-loading"]')).toBeVisible();
        await shot(page, "list-loading", view);
      });

      test(`pull request from its row: ${view}`, async ({ page }) => {
        await mockPost("gh/pr-detail-delay?ms=60000");
        const v = await open(page, view, prTab(139));
        await expect(v.locator(view === "preview" ? ".menu-pending" : '[data-testid="pr-seed-body"]')).toBeVisible();
        await shot(page, "pr-seeded", view);
      });

      test(`pull request not found: ${view}`, async ({ page }) => {
        const v = await open(page, view, prTab(9999));
        await expect(v.getByText("Pull request not found")).toBeVisible();
        await shot(page, "pr-not-found", view);
      });

      test(`pull request updating: ${view}`, async ({ page }) => {
        await mockPost("gh/pr-stale?repo=alexwaumann/code-foundry&number=145&ms=-1");
        const v = await open(page, view, prTab(145));
        await expect(v.getByText("Updating…")).toBeVisible({ timeout: 5000 });
        await shot(page, "pr-updating", view);
      });

      test(`merge confirmation: ${view}`, async ({ page }) => {
        const v = await open(page, view, prTab(142));
        await v.getByRole("button", { name: /merge/i }).first().click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await shot(page, "pr-merge", view);
      });
    }
  });
}
