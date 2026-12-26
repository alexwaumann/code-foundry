import { expect, type FrameLocator, type Page } from "@playwright/test";
import { SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";
import { paneNode, rowNode } from "./shell";
import { openLayout, PR_PANE, PRS_TAB, prTab, sizePane } from "./shell-pages";

/**
 * The pull request views in the whole app, as the app's own plugin draws them
 * (plugins/bundled/pull-requests, served by the mock from that folder). The mock answers their
 * reads from the same world as the window's (mock/prGet.ts, pageReads.ts).
 */

/** The page shown in pane `paneId`: the native page that lies over that pane's body. */
export async function pageIn(page: Page, paneId: string): Promise<FrameLocator> {
  const pages = page.locator(SHOWN_PAGE);
  await expect.poll(async () => {
    const pane = await page.locator(`[data-pane-id="${paneId}"]`).boundingBox();
    if (!pane) return -1;
    const boxes = await pages.evaluateAll((frames) => frames.map((f) => f.getBoundingClientRect().toJSON() as DOMRect));
    return boxes.findIndex((b) => b.width > 0 && b.left >= pane.x - 1 && b.left + b.width <= pane.x + pane.width + 1);
  }).toBeGreaterThanOrEqual(0);
  const pane = await page.locator(`[data-pane-id="${paneId}"]`).boundingBox();
  const boxes = await pages.evaluateAll((frames) => frames.map((f) => f.getBoundingClientRect().toJSON() as DOMRect));
  const index = boxes.findIndex((b) => !!pane && b.width > 0 && b.left >= pane.x - 1 && b.left + b.width <= pane.x + pane.width + 1);
  return pages.nth(index).contentFrame();
}

/** The Pull Requests page as the space's one tab (pane p-1), its rows drawn. */
export async function openPrsPage(page: Page): Promise<FrameLocator> {
  await nativePages(page);
  await openLayout(page, paneNode("p-1", [PRS_TAB]), "p-1");
  const frame = await pageIn(page, "p-1");
  await expect(frame.locator(".queue-row").first()).toBeVisible();
  return frame;
}

/**
 * The Pull Requests page (pane p-1) with pull request `n` in a pane to its right (PR_PANE), that
 * pane focused and `width` wide when given: the pull request's page, its title drawn.
 */
export async function openPrPageBeside(page: Page, n: number, width?: number): Promise<FrameLocator> {
  await nativePages(page);
  await openLayout(page, rowNode([paneNode("p-1", [PRS_TAB]), paneNode(PR_PANE, [prTab(n)])], [0.55, 0.45]), PR_PANE);
  if (width !== undefined) await sizePane(page, PR_PANE, width);
  const frame = await pageIn(page, PR_PANE);
  // The whole read, not the row's first paint: the Diff button counts the files.
  await expect(diffButton(frame)).toBeVisible();
  return frame;
}

/**
 * Thread `thread` (pane p-1) with pull request `n` as its linked tab in a pane to its right
 * (PR_PANE), that pane focused: the pull request's page, its whole read drawn.
 */
export async function openPrPageBesideThread(page: Page, thread: string, n: number): Promise<FrameLocator> {
  await nativePages(page);
  await openLayout(page, rowNode([paneNode("p-1", [{ id: `t-${thread}`, kind: "thread", thread }]), paneNode(PR_PANE, [prTab(n, thread)])], [0.55, 0.45]), PR_PANE);
  const frame = await pageIn(page, PR_PANE);
  await expect(diffButton(frame)).toBeVisible();
  return frame;
}

/** The pull request page's Diff button: it opens the pull request's diff beside the page's tab (diff.open). */
export const diffButton = (frame: FrameLocator) => frame.locator(".detail-nav .diff");

/** The page of the pull request tab that is active in its pane (one pane shows one). */
export async function shownPrPage(page: Page): Promise<FrameLocator> {
  const active = page.locator('[data-testid="shell-tab"][data-kind="pullrequest"][data-active="true"]');
  await expect(active).toHaveCount(1);
  const pane = await page.locator('[data-testid="shell-pane"]', { has: active }).getAttribute("data-pane-id");
  return pageIn(page, String(pane));
}

/** A pull request page's "owner/name #N" above its title. */
export const prRef = (frame: FrameLocator) => frame.locator(".review-header .repo");
