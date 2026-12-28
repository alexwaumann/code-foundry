import { expect, type Locator, type Page } from "@playwright/test";
import { layoutState, openShellApp, paneNode, paneOf, seedLayout, type LayoutNode } from "./shell";
import { focusForNarrow, paneMinimumOf, windowFor } from "./shell-surfaces";

/**
 * Helpers for the Pull Requests and Projects pages and a pull request's tab in the window shell:
 * the pages are tabs (one per space), and a pull request is a tab of its own, seeded beside the
 * page in a pane sized to the width a test measures at. The pull request views' own: prPages.ts.
 */

export const SLUG = "alexwaumann/code-foundry";

/** The Pull Requests page's tab. */
export const PRS_TAB: Record<string, unknown> = { id: "t-prs", kind: "prs", title: "Pull Requests" };
/** The Projects tab (the index; `params.project` or `params.workspace` for a page). */
export const PROJECTS_TAB: Record<string, unknown> = { id: "t-proj", kind: "projects", title: "Projects" };
/** The Usage page's tab: the app's own view that a spec puts beside what it tests. */
export const USAGE_TAB: Record<string, unknown> = { id: "t-usage", kind: "usage", title: "Usage" };
/** A pull request's tab, linked to no thread (as one opened from the Pull Requests page), or to `thread`. */
export const prTab = (n: number, thread?: string): Record<string, unknown> => ({
  id: `t-pr-${String(n)}`,
  kind: "pullrequest",
  ...(thread ? { thread } : {}),
  params: { slug: SLUG, number: String(n) },
  title: `#${String(n)}`,
});

/** The app showing `root`, focus on pane `focus`. */
export async function openLayout(page: Page, root: LayoutNode, focus: string): Promise<void> {
  await seedLayout(root, focus);
  await openShellApp(page);
}

/** The Projects tab as the space's one tab, on its index. */
export async function openProjectsTab(page: Page): Promise<void> {
  await openLayout(page, paneNode("p-1", [PROJECTS_TAB]), "p-1");
  await expect(page.getByTestId("projects-page")).toHaveAttribute("data-page", "index");
}

/** The pane a pull request's tab sits in, beside the Pull Requests page. */
export const PR_PANE = "p-pr";

/** The split above a pane (in the seeded layouts: the root row) and the pane's index in it. */
function splitOf(root: LayoutNode | null, paneId: string): { id: string; index: number; sizes: number[] } | null {
  if (!root || root.t === "pane") return null;
  const i = root.kids.findIndex((k) => k.t === "pane" && k.id === paneId);
  if (i >= 0) return { id: root.id, index: i, sizes: root.sizes };
  for (const k of root.kids) {
    const s = splitOf(k, paneId);
    if (s) return s;
  }
  return null;
}

/**
 * Sizes a pane of a two-pane row split to `width` px through the layout's set_sizes (what a
 * gutter drag sends), correcting by what it measures until the pane is that wide. A width under
 * the pane's minimum narrows the window instead (windowFor).
 */
export async function sizePane(page: Page, paneId: string, width: number): Promise<void> {
  const pane = paneOf(page, paneId);
  const measure = async () => Math.round((await pane.boundingBox())?.width ?? 0);
  // Under the pane's minimum, proportions cannot draw it: a smaller window does.
  if (width < paneMinimumOf((await layoutState()).spaces[0]?.root ?? null, paneId, true)) {
    await focusForNarrow(page, paneId);
    await windowFor(page, measure, width, true);
    await expect.poll(measure).toBe(width);
    return;
  }
  const rev = async (): Promise<number> => Number(await page.evaluate(`__cfModule("/src/stores/layout.ts").then((m) => m.useLayoutStore.getState().rev)`));
  for (let i = 0; i < 4; i++) {
    const now = await measure();
    if (Math.abs(now - width) <= 0.5) break;
    const split = splitOf(((await layoutState()).spaces[0]?.root ?? null), paneId);
    if (!split || split.sizes.length !== 2) throw new Error(`pane ${paneId} is not in a two-pane split`);
    const grid = (await page.getByTestId("shell-grid").boundingBox())?.width ?? 0;
    const f = Math.min(0.95, Math.max(0.05, (split.sizes[split.index] ?? 0.5) + (width - now) / (grid - 12)));
    const sizes = split.index === 0 ? [f, 1 - f] : [1 - f, f];
    const before = await rev();
    await page.evaluate(`__cfModule("/src/stores/layout.ts").then((m) => m.applyLayout({ op: "set_sizes", split: ${JSON.stringify(split.id)}, sizes: ${JSON.stringify(sizes)} }))`);
    await expect.poll(rev).toBeGreaterThan(before);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    // The other pane held at its 480px minimum: no proportion gives this one more room; a wider window does.
    if ((await measure()) === now) {
      await windowFor(page, measure, width, true);
      break;
    }
  }
  await expect.poll(measure).toBe(width);
}

/** A pane's tab by id. */
export const tabIn = (page: Page, paneId: string, tabId: string): Locator => paneOf(page, paneId).locator(`[data-testid="shell-tab"][data-tab-id="${tabId}"]`);
