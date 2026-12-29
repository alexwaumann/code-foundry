import { expect, selectors, type FrameLocator, type Page } from "@playwright/test";
import { nativePages } from "./page-port";
import { paneNode, rowNode } from "./shell";
import { openLayout, PR_PANE, PRS_TAB, prTab, sizePane } from "./shell-pages";

/**
 * The pull request views in the whole app, as the app's own plugin draws them
 * (plugins/bundled/pull-requests, served by the mock from that folder). The mock answers their
 * reads from the same world as the window's (mock/prGet.ts, pageReads.ts).
 */

/**
 * The page shown in a pane, as a selector that Playwright evaluates anew at each use: the native
 * page that lies over that pane's body and is not parked (a parked one is 0 wide, or transparent
 * and behind the window). Not one frame, and not a place among the shown pages: a tab that opens
 * over another page in the same pane is another frame, and a page closed or hidden beside it takes
 * its frame out of the shown list, so a place would then name another frame, or none.
 */
const paneEngine = () => ({
  query(root: Element | Document, paneId: string): Element | null {
    return this.queryAll(root, paneId)[0] ?? null;
  },
  queryAll(root: Element | Document, paneId: string): Element[] {
    const doc = root.ownerDocument ?? root;
    const pane = doc.querySelector(`[data-pane-id="${paneId}"]`)?.getBoundingClientRect();
    if (!pane) return [];
    return [...doc.querySelectorAll<HTMLElement>('[data-testid="native-page"]')].filter((f) => {
      const b = f.getBoundingClientRect();
      return f.style.opacity !== "0" && f.style.zIndex !== "-1" && b.width > 0 &&
        b.left >= pane.x - 1 && b.left + b.width <= pane.x + pane.width + 1 && b.top >= pane.y - 1 && b.top + b.height <= pane.y + pane.height + 1;
    });
  },
});
// Once a worker: a spec file loads before any page of its tests is made.
await selectors.register("pane-page", paneEngine).catch((e: unknown) => {
  if (!String(e).includes("already registered")) throw e;
});

/** The page shown in pane `paneId`, once there is one. */
export async function pageIn(page: Page, paneId: string): Promise<FrameLocator> {
  const shown = page.locator(`pane-page=${paneId}`);
  await expect(shown).toHaveCount(1);
  return shown.contentFrame();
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
