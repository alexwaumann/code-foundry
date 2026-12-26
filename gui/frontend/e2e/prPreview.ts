import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, type FrameLocator, type Page } from "@playwright/test";
import { invokeAs, mockPost, mockUrl } from "./fixtures";
import { nativePages } from "./page-port";
import { paneNode, rowNode } from "./shell";
import { openLayout, PR_PANE, PRS_TAB, prTab, sizePane } from "./shell-pages";

/**
 * The pull requests preview (plugins/bundled/pull-requests-preview) in the whole app: its files
 * on the mock's disk, installed, and chosen for the dashboard and the pull request tab, as a user
 * chooses it under Default views. The mock answers its reads from the same world as the window's
 * (mock/prGet.ts, pageReads.ts).
 */
const NAME = "pull-requests-preview";

/** The package's files that a page loads, by their paths in its folder. */
function packageFiles(): Record<string, string> {
  const root = fileURLToPath(new URL(`../../../plugins/bundled/${NAME}/`, import.meta.url));
  const files = ["plugin.json", ...readdirSync(`${root}ui`, { recursive: true }).map((file) => `ui/${String(file)}`)].filter((file) => /\.(?:json|js|html|css)$/.test(file));
  return Object.fromEntries(files.map((file) => [file, readFileSync(root + file, "utf8")]));
}

/** Before the app opens: the preview draws `views` ("prs" the dashboard, "pr" a pull request's tab). */
export async function choosePreview(page: Page, views: readonly ("prs" | "pr")[] = ["prs", "pr"]): Promise<void> {
  const files = packageFiles();
  const dir = `/Users/dev/src/${NAME}`;
  // In the request's body: a module is longer than a query may be.
  for (const [path, text] of Object.entries(files)) {
    const res = await fetch(`${mockUrl}/__mock/fs/write?path=${encodeURIComponent(`${dir}/${path}`)}`, { method: "POST", body: text });
    expect(res.ok, path).toBe(true);
  }
  const installed = await invokeAs("", "plugin.install", { ref: dir, enable: "true" }, true);
  expect(installed.ok, installed.message).toBe(true);
  const settings = { prs: `plugins.pull_requests_view=plugin.${NAME}.queue`, pr: `plugins.pull_request_view=plugin.${NAME}.detail` };
  await mockPost(`settings/external?${views.map((v) => settings[v]).join("&")}`);
  await nativePages(page);
}

/** The page shown in pane `paneId`: the native page that lies over that pane's body. */
export async function previewIn(page: Page, paneId: string): Promise<FrameLocator> {
  const pages = page.locator('[data-testid="native-page"]');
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

/** The preview's dashboard as the space's one tab (pane p-1), its rows drawn. */
export async function openPreviewPrs(page: Page): Promise<FrameLocator> {
  await choosePreview(page);
  await openLayout(page, paneNode("p-1", [PRS_TAB]), "p-1");
  const frame = await previewIn(page, "p-1");
  await expect(frame.locator(".queue-row").first()).toBeVisible();
  return frame;
}

/**
 * The preview's dashboard (pane p-1) with pull request `n` in a pane to its right (PR_PANE), that
 * pane focused and `width` wide when given: the pull request's page, its title drawn.
 */
export async function openPreviewPrBesidePage(page: Page, n: number, width?: number): Promise<FrameLocator> {
  await choosePreview(page);
  await openLayout(page, rowNode([paneNode("p-1", [PRS_TAB]), paneNode(PR_PANE, [prTab(n)])], [0.55, 0.45]), PR_PANE);
  if (width !== undefined) await sizePane(page, PR_PANE, width);
  const frame = await previewIn(page, PR_PANE);
  // The whole read, not the row's first paint: the Diff button counts the files.
  await expect(frame.locator(".detail-nav .diff")).toBeVisible();
  return frame;
}
