import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

/**
 * The sidebar menu's New thread and search controls answering the pointer as buttons, and New
 * thread's key in plain text (docs/notes/sidebar-new-thread-hover.md). Screenshots only: the key's
 * text, its absence when unbound and the rail's tooltips are vitest's (Sidebar.test.tsx,
 * rail/SidebarRail.test.tsx); a hover colour needs no assertion. SHOTS=<dir> for the PR's
 * screenshots (WebKit, dark and light).
 */

test.beforeEach(async () => {
  await resetMock();
  await mockPost("thread?state=idle");
  await mockPost("search?stepMs=120&hits=2");
});

/** The menu pane and a margin around it, wide enough for a rail tooltip beside it. */
async function around(el: Locator, width: number): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await el.boundingBox();
  if (!b) throw new Error("no box");
  return { x: Math.max(0, b.x - 8), y: Math.max(0, b.y - 8), width, height: b.height + 16 };
}

/** Shoots once finite animations (a tooltip's fade) are done. */
async function shoot(page: Page, el: Locator, width: number, path: string): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  await page.screenshot({ path, clip: await around(el, width) });
}

/** SHOTS=<dir>: the expanded menu at rest and hovered, the search row hovered, the rail's two buttons hovered with their tooltips; dark and light. */
for (const scheme of ["dark", "light"] as const) {
  test(`sidebar new thread hover screenshots (${scheme})`, async ({ page }, info) => {
    const shots = process.env.SHOTS;
    test.skip(!shots || info.project.name !== "webkit", "SHOTS=<dir> with WebKit only");
    const at = (name: string) => `${shots ?? ""}/menu-${name}${scheme === "light" ? "-light" : ""}.png`;
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1280, height: 800 });
    await openApp(page);
    // A thread open, so New thread is not the current page (the fresh app shows its composer).
    await page.locator('[data-row-key="s:s-1"]').click();
    await expect(page.getByTestId("sidebar-new-thread")).not.toHaveAttribute("aria-current", "page");
    const menu = page.getByTestId("sidebar-menu");
    await page.mouse.move(900, 600);
    await shoot(page, menu, 280, at("rest"));
    await page.getByTestId("sidebar-new-thread").hover();
    await shoot(page, menu, 280, at("new-hover"));

    // The rail: each button hovered, its tooltip beside it.
    await page.getByTestId("top-bar-sidebar-toggle").click();
    await expect(page.getByTestId("sidebar-rail")).toBeVisible();
    const rail = page.getByTestId("rail-menu");
    await page.getByTestId("rail-new-thread").hover();
    await expect(page.getByRole("tooltip")).toBeVisible();
    await shoot(page, rail, 220, at("rail-new-hover"));
    await page.mouse.move(900, 600);
    await expect(page.getByRole("tooltip")).toBeHidden();
    await page.getByTestId("rail-search").hover();
    await expect(page.getByRole("tooltip")).toBeVisible();
    await shoot(page, rail, 220, at("rail-search-hover"));
    await page.mouse.move(900, 600);
    await page.getByTestId("top-bar-sidebar-toggle").click();
    await expect(menu).toBeVisible();

    // A search left behind the closed dialog: its row in the menu, hovered.
    await page.keyboard.press("Meta+Shift+F");
    await page.keyboard.type("where did we decide the badge fix?");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("search-dialog").getByTestId("agent-results")).toHaveAttribute("data-status", "running");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("nav-search")).toHaveAttribute("data-state", "results");
    await page.mouse.move(900, 600);
    await page.getByTestId("nav-search").hover();
    await shoot(page, menu, 280, at("search-hover"));
  });
}
