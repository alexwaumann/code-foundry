import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { CF, invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";
import { nativePages } from "./page-port";
import { paneOf } from "./shell";
import { openPrBesidePage, PR_PANE } from "./shell-pages";

/**
 * A plugin chosen for the Diff tabs, for what only the whole app shows: one document through every
 * change of the sides and the file, with the app's name for the tab; what the page set after a
 * reload of the window; a thread's band above the page, and the original with it while the plugin
 * fails. What a page is told and what it may set are src/components/diff/DiffPage.test.tsx's and
 * src/surfaces/pageLocation.test.ts's.
 */

const surface = (id: string, scope: string, provides: string) => ({ id, title: "Changes", scope, provides, entry: "ui/index.html" });
const MANIFEST = JSON.stringify({
  name: "side-viewer", displayName: "Side Viewer", version: "0.1.0", protocol: 1, uiVersion: 2,
  surfaces: [surface("diff", "worktree", "diff"), surface("pr-diff", "pr", "pull-request-diff")],
});
const PAGE = `<p id="of"></p><p id="now"></p><button id="sides">Staged</button><button id="file">Next file</button><script>
  const $ = (id) => document.getElementById(id);
  const side = (s) => s ? s.ref || s.kind : "none";
  cfView.subscribe(({ model, location }) => {
    $("of").textContent = model.worktreePath || model.repo + "#" + model.number;
    $("now").textContent = [side(location.base), side(location.head), location.path || "no file", location.seq ? "opened at it" : "", location.paths ? "only " + location.paths : "", location.hide ? "without " + location.hide : ""].filter(Boolean).join(", ");
  });
  $("sides").onclick = () => cfView.setLocation({ base: { kind: "ref", ref: "HEAD" }, head: { kind: "index" } });
  $("file").onclick = () => cfView.setLocation({ path: "src/next.ts" });
</script>`;

const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]:not([style*="width: 0px"])');
const diffTab = (page: Page) => page.locator('[data-testid="shell-tab"][data-kind="diff"]');

let disk: Awaited<ReturnType<typeof devPlugin>>;

async function run(name: string, args: Record<string, string>): Promise<void> {
  const { ok, message } = await invokeAs("s-1", name, args);
  expect(ok, message).toBe(true);
}

test.beforeEach(async () => {
  await resetMock();
  disk = await devPlugin("/Users/dev/src/side-viewer", { "ui/index.html": PAGE, "plugin.json": MANIFEST });
  await mockPost("settings/external?plugins.diff_view=plugin.side-viewer.diff&plugins.pull_request_diff_view=plugin.side-viewer.pr-diff");
});

test("one document shows every comparison of a checkout, and what it set is there after a reload", async ({ page }) => {
  const pages = await nativePages(page);
  await openApp(page);
  await row(page, "s:s-1").click();
  await run("view.panel.diff", { path: `${CF}/README.md` });
  await expect(viewer(page).locator("#now")).toHaveText("merge-base, working-tree, README.md, opened at it");
  await expect(page.getByTestId("diff-surface")).toHaveCount(0);
  const documents = await pages.documents();
  const name = await diffTab(page).textContent();

  await viewer(page).locator("#sides").click();
  await expect(viewer(page).locator("#now")).toHaveText("HEAD, index, README.md, opened at it");
  await expect(diffTab(page)).toHaveText("Staged vs HEAD");
  expect(name).not.toBe("Staged vs HEAD");
  await viewer(page).locator("#file").click();
  await expect(viewer(page).locator("#now")).toHaveText("HEAD, index, src/next.ts, opened at it");
  expect(await pages.documents()).toBe(documents);

  await page.reload();
  await expect(viewer(page).locator("#now")).toHaveText("HEAD, index, src/next.ts, opened at it");
  await expect(diffTab(page)).toHaveText("Staged vs HEAD");
});

test("a thread's words are in the app's band above the page, and stay while the original is drawn", async ({ page }) => {
  await nativePages(page);
  await openApp(page);
  await row(page, "s:s-1").click();
  await run("view.panel.diff", { path: `${CF}/README.md`, title: "Read me", note: "Only the first part", hide: "compare" });
  await expect(viewer(page).locator("#now")).toContainText("without compare");
  const band = page.getByTestId("diff-model-band");
  await expect(band).toContainText("Only the first part");
  await expect(diffTab(page)).toHaveText("Read me");
  const [over, under] = [await band.boundingBox(), await page.locator('[data-testid="native-page"]:not([style*="width: 0px"])').boundingBox()];
  expect((over?.y ?? 0) + (over?.height ?? 0)).toBeLessThanOrEqual((under?.y ?? 0) + 1);

  await disk("plugin.json", "{");
  await invokeAs("", "plugin.restart", { name: "side-viewer" });
  await expect(page.getByTestId("diff-surface")).toBeVisible();
  await expect(page.getByTestId("native-page")).toHaveCount(0);
  await expect(band).toHaveCount(1);
  await disk("plugin.json", MANIFEST);
  await invokeAs("", "plugin.restart", { name: "side-viewer" });
  await expect(page.getByTestId("diff-surface")).toHaveCount(0);

  await page.getByTestId("diff-reveal").click();
  await expect(viewer(page).locator("#now")).not.toContainText("without");
});

test("a pull request's Diff button opens the chosen viewer", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await nativePages(page);
  await openPrBesidePage(page, 145, 760);
  const pane = paneOf(page, PR_PANE);
  await pane.getByTestId("pr-diff-button").click();
  await expect(viewer(page).locator("#of")).toHaveText(/#145$/);
  await expect(pane.getByTestId("pr-diff")).toHaveCount(0);
  await expect(pane.locator('[data-testid="shell-tab"][data-kind="prdiff"]')).toContainText("Diff #145");
  await viewer(page).locator("#file").click();
  await expect(viewer(page).locator("#now")).toContainText("src/next.ts");
});
