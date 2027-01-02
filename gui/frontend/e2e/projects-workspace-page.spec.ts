import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { mockPost, mockUrl, resetMock } from "./fixtures";
import { navRow, openProjectsPage } from "./projectsPages";
import { paneOf } from "./shell";

/**
 * A workspace's page in the Projects tab as the app's own plugin draws it
 * (plugins/bundled/projects): what only a browser shows. The mock's projects: code-foundry
 * (repo-cf) and ghostty-playground (repo-gp) on GitHub, dotfiles (repo-dot, origin not on GitHub),
 * sketches (repo-sk) and writing (repo-wr, no git).
 */

test.beforeEach(async () => {
  await resetMock();
});

async function twoWorkspaces(): Promise<{ shop: string; mono: string }> {
  const shop = (await mockPost("workspace?name=shop&projects=repo-gp,repo-cf")) as { id: string };
  const mono = (await mockPost("workspace?name=mono&projects=repo-dot&root=/Users/dev/mono&instructions=CLAUDE.md&skills=release,demo")) as { id: string };
  return { shop: shop.id, mono: mono.id };
}

/** Workspace `id`'s page in the Projects tab (pane p-1). */
function openWorkspace(page: Page, id: string): Promise<FrameLocator> {
  return openProjectsPage(page, { workspace: id });
}

test("a rooted workspace: View opens the root's instructions as a File tab in the page's own pane", async ({ page }) => {
  const { mono } = await twoWorkspaces();
  // The file is there, as a rooted workspace's instructions are.
  const res = await fetch(`${mockUrl}/__mock/fs/write?path=${encodeURIComponent("/Users/dev/mono/CLAUDE.md")}`, { method: "POST", body: "# mono\n" });
  expect(res.ok).toBe(true);
  const frame = await openWorkspace(page, mono);
  await frame.getByRole("button", { name: "View", exact: true }).click();
  const tab = paneOf(page, "p-1").locator('[data-testid="shell-tab"][data-kind="file"]');
  await expect(tab).toHaveText("CLAUDE.md");
  await expect(tab).toHaveAttribute("data-active", "true");
});

test("a member's Remove asks nothing: its row goes, and the window's Undo toast brings it back", async ({ page }) => {
  const { shop } = await twoWorkspaces();
  const frame = await openWorkspace(page, shop);
  const cf = navRow(frame, `wm:${shop}:repo-cf`);
  await cf.hover();
  await cf.getByRole("button", { name: "Remove" }).click();
  await expect(cf).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Removed code-foundry from “shop”" });
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(cf).toBeVisible();
});

test("a member's actions (Start here) are hidden at rest and shown on hover", async ({ page }) => {
  const { shop } = await twoWorkspaces();
  const frame = await openWorkspace(page, shop);
  const cf = navRow(frame, `wm:${shop}:repo-cf`);
  const actions = cf.locator(".row-actions");
  await expect(actions).toHaveCSS("opacity", "0");
  await cf.hover();
  await expect(actions).toHaveCSS("opacity", "1");
  await expect(actions.getByRole("button", { name: "Start here" })).toBeVisible();
});

test("the page ⋯'s Open in Finder is the split item: › block at full height, its submenu on hover there, a click on its text reveals", async ({ page }) => {
  const { mono } = await twoWorkspaces();
  const frame = await openWorkspace(page, mono);
  await frame.getByRole("button", { name: "More workspace actions" }).click();
  const menu = frame.locator(".menu");
  const split = menu.locator(".open-in-item");
  const more = split.locator("[data-open-in-more]");
  const submenu = frame.locator(".menu-open-in");
  const geo = await more.evaluate((e) => {
    const item = e.closest('[role="menuitem"]') as HTMLElement;
    const a = getComputedStyle(e, "::after");
    const ib = item.getBoundingClientRect();
    const mb = e.getBoundingClientRect();
    return { w: a.width, h: a.height, itemH: `${String(item.offsetHeight)}px`, position: getComputedStyle(item).position, inside: mb.right <= ib.right && mb.left >= ib.left };
  });
  expect(geo).toEqual({ w: "32px", h: geo.itemH, itemH: geo.itemH, position: "relative", inside: true });
  await split.hover({ position: { x: 20, y: 8 } });
  await expect(submenu).toHaveCount(0);
  await more.hover();
  await expect(submenu).toBeVisible();
  await split.hover({ position: { x: 20, y: 8 } });
  await expect(submenu).toHaveCount(0);
  await split.click({ position: { x: 20, y: 8 } });
  await expect(menu).toHaveCount(0);
});
