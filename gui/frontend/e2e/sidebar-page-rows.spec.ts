import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

/**
 * The sidebar's Pull Requests and Projects rows and the rail's icons for them
 * (docs/notes/sidebar-page-rows.md). Screenshots only: the rows, their order, the current row,
 * the count and the command each runs are vitest's (SidebarMenu.test.tsx, rail/SidebarRail.test.tsx);
 * where a page's tab opens is the daemon's. SHOTS=<dir> for the PR's screenshots (WebKit, dark
 * and light). The rest and rail shots run on a tree without the rows too, for the "before" shots.
 */

test.beforeEach(async () => {
  await resetMock();
  await mockPost("thread?state=idle");
});

/** Shoots the top of the sidebar once finite animations (a tooltip's fade) are done. */
async function shoot(page: Page, width: number, path: string): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  await page.screenshot({ path, clip: { x: 0, y: 0, width, height: 300 } });
}

/** SHOTS=<dir>: the menu at rest, on the Pull Requests page, Projects hovered; the rail at rest, its Pull Requests tooltip, on Projects; dark and light. */
for (const scheme of ["dark", "light"] as const) {
  test(`sidebar page rows screenshots (${scheme})`, async ({ page }, info) => {
    const shots = process.env.SHOTS;
    test.skip(!shots || info.project.name !== "webkit", "SHOTS=<dir> with WebKit only");
    const at = (name: string) => `${shots ?? ""}/pages-${name}${scheme === "light" ? "-light" : ""}.png`;
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1280, height: 800 });
    await openApp(page);
    // A thread open, so no menu row is the current page (the fresh app shows its composer).
    await page.locator('[data-row-key="s:s-1"]').click();
    await expect(page.getByTestId("sidebar-new-thread")).not.toHaveAttribute("aria-current", "page");
    const rows = (await page.getByTestId("nav-pullrequests").count()) > 0;
    if (rows) await expect(page.getByTestId("nav-pullrequests-count")).toBeVisible();
    await page.mouse.move(900, 600);
    await shoot(page, 300, at("rest"));
    const toggle = page.getByTestId("top-bar-sidebar-toggle");
    await toggle.click();
    await expect(page.getByTestId("sidebar-rail")).toBeVisible();
    await shoot(page, 240, at("rail-rest"));
    await toggle.click();
    await expect(page.getByTestId("sidebar-menu")).toBeVisible();

    if (rows) {
      await page.getByTestId("nav-pullrequests").click();
      await expect(page.getByTestId("nav-pullrequests")).toHaveAttribute("aria-current", "page");
      await expect(page.getByTestId("prs-page")).toBeVisible();
      await page.mouse.move(900, 600);
      await shoot(page, 300, at("on-prs"));
      await page.getByTestId("nav-projects").hover();
      await shoot(page, 300, at("projects-hover"));
    }

    if (rows) {
      await page.mouse.move(900, 600);
      await toggle.click();
      await expect(page.getByTestId("sidebar-rail")).toBeVisible();
      await page.getByTestId("rail-pullrequests").hover();
      await expect(page.getByRole("tooltip")).toBeVisible();
      await shoot(page, 240, at("rail-prs-hover"));
      await page.mouse.move(900, 600);
      await expect(page.getByRole("tooltip")).toBeHidden();
      await page.getByTestId("rail-projects").click();
      await expect(page.getByTestId("rail-projects")).toHaveAttribute("aria-current", "page");
      await page.mouse.move(900, 600);
      await shoot(page, 240, at("rail-on-projects"));
    }
  });
}
