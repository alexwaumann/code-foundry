import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { CF, invokeAs, mockPost, openApp, resetMock, row, threadsOpenAsTabs, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, paneOf, seedLayout, threadTab } from "./shell";
import { diffButton, openPrPageBeside, pageIn } from "./prPages";
import { PR_PANE } from "./shell-pages";

/**
 * A plugin chosen for the Diff tabs, for what only the whole app shows: one document through every
 * change of the sides and the file, with the app's name for the tab; what the page set after a
 * reload of the window; back and forward between tabs; a thread's band above the page, and the
 * original with it while the plugin fails. What a page is told and what it may set are
 * src/components/diff/DiffPage.test.tsx's and src/surfaces/pageLocation.test.ts's.
 */

const surface = (id: string, scope: string, provides: string) => ({ id, title: "Changes", scope, provides, entry: "ui/index.html" });
const MANIFEST = JSON.stringify({
  name: "side-viewer", displayName: "Side Viewer", version: "0.1.0", protocol: 2,
  surfaces: [surface("diff", "worktree", "diff")],
});
const PAGE = `<p id="of"></p><p id="now"></p><button id="sides">Staged</button><button id="file">Next file</button>
<p id="heard"></p><p id="files"></p><pre id="text"></pre><p id="failed"></p><script>
  const $ = (id) => document.getElementById(id);
  const side = (s) => s ? s.ref || s.kind : "none";
  const read = async (...args) => {
    const result = await cfView.read(...args);
    if (!result.ok && result.reason !== "cancelled") $("failed").textContent += args[0] + ": " + result.error;
    return result.ok ? result.data : null;
  };
  // A side as diff.get and diff.file name it.
  const word = (s) => s && ({ "working-tree": "working", index: "staged" }[s.kind] || s.ref || s.kind);
  let last, stop = () => {};
  // What the page operations say of it: the files that differ, and the one that the tab is at.
  function compare({ projectId, worktreePath: worktree }, { base, head, path }) {
    const now = JSON.stringify([worktree, base, head, path]);
    if (now === last) return;
    last = now;
    stop();
    const sides = { ...(base && { base: word(base) }), ...(head && { head: word(head) }) };
    stop = cfView.watch("diff.get", { project: projectId, worktree }, async (changes) => {
      if (changes.ok) $("heard").textContent = changes.data.etag;
      const list = await read("diff.get", { project: projectId, worktree, ...sides });
      if (!list || now !== last) return;
      $("files").textContent = list.items.map((f) => f.status + " " + f.path).join(", ");
      const file = list.items.find((f) => f.path === path);
      const version = file && await read("diff.file", { project: projectId, worktree, side: word(head) || "working", path, etag: file.headEtag });
      if (now === last) $("text").textContent = version ? version.text : "";
    }, { select: ["etag"] });
  }
  async function patch({ repo, number }) {
    if (last) return;
    last = "read";
    const pr = await read("pr.get", { repo, number });
    const diff = pr && await read("diff.get", { repo, number, head: pr.commit.sha });
    if (diff) $("files").textContent = diff.patch.text.match(/^diff --git .*$/gm).join(", ");
  }
  cfView.subscribe(({ model, location }) => {
    $("of").textContent = model.worktreePath || model.repo + "#" + model.number + (model.threadId ? " of " + model.threadId : "");
    $("now").textContent = [side(location.base), side(location.head), location.path || "no file", location.seq ? "opened at it" : "", location.paths ? "only " + location.paths : "", location.hide ? "without " + location.hide : ""].filter(Boolean).join(", ");
    if (model.worktreePath) compare(model, location);
    else patch(model);
  });
  $("sides").onclick = () => cfView.setLocation({ base: { kind: "ref", ref: "HEAD" }, head: { kind: "index" } });
  $("file").onclick = () => cfView.setLocation({ path: "src/next.ts" });
</script>`;

const viewer = (page: Page) => page.frameLocator(SHOWN_PAGE);
const diffTab = (page: Page) => page.locator('[data-testid="shell-tab"][data-kind="diff"]');

let disk: Awaited<ReturnType<typeof devPlugin>>;

async function run(name: string, args: Record<string, string>): Promise<void> {
  const { ok, message } = await invokeAs("s-1", name, args);
  expect(ok, message).toBe(true);
}

test.beforeEach(async () => {
  await resetMock();
  disk = await devPlugin("/Users/dev/src/side-viewer", { "ui/index.html": PAGE, "plugin.json": MANIFEST });
  await mockPost("settings/external?plugins.diff_view=plugin.side-viewer.diff");
});

test("one document shows every comparison of a checkout, and what it set is there after a reload", async ({ page }) => {
  const pages = await nativePages(page);
  await openApp(page);
  await row(page, "s:s-1").click();
  await run("diff.open", { path: `${CF}/README.md` });
  await expect(viewer(page).locator("#now")).toHaveText("merge-base, working-tree, README.md, opened at it");
  await expect(page.getByTestId("diff-surface")).toHaveCount(0);
  await expect(viewer(page).locator("#files")).toContainText("modified README.md, untracked");
  await expect(viewer(page).locator("#text")).toContainText("from one window");
  const documents = await pages.documents();
  const name = await diffTab(page).textContent();

  await viewer(page).locator("#sides").click();
  await expect(viewer(page).locator("#now")).toHaveText("HEAD, index, README.md, opened at it");
  await expect(diffTab(page)).toHaveText("Staged vs HEAD");
  expect(name).not.toBe("Staged vs HEAD");
  // What is staged is the file as it was committed.
  await expect(viewer(page).locator("#text")).toHaveText(/across git worktrees\.\n/);
  await viewer(page).locator("#file").click();
  await expect(viewer(page).locator("#now")).toHaveText("HEAD, index, src/next.ts, opened at it");
  await expect(viewer(page).locator("#text")).toBeEmpty();
  expect(await pages.documents()).toBe(documents);
  await expect(viewer(page).locator("#failed")).toBeEmpty();

  await page.reload();
  await expect(viewer(page).locator("#now")).toHaveText("HEAD, index, src/next.ts, opened at it");
  await expect(diffTab(page)).toHaveText("Staged vs HEAD");
});

test("back and forward go from tab to tab, each where it was left", async ({ page }) => {
  await threadsOpenAsTabs();
  const pages = await nativePages(page);
  const tab = (id: string, worktree: string) => ({ id, kind: "diff", thread: "s-1", params: { project: "repo-cf", worktree } });
  await seedLayout(paneNode("p-1", [threadTab("s-1"), tab("t-a", CF), tab("t-b", `${CF}.worktrees/feat-sidebar`)]));
  await openShellApp(page);
  const at = (id: string) => page.locator(`[data-testid="shell-tab"][data-tab-id="${id}"]`);
  await at("t-a").click();
  // Before a page has heard its location, what it sets is dropped: it knows no tab yet.
  await expect(viewer(page).locator("#now")).toContainText("no file");
  await viewer(page).locator("#file").click();
  await expect(viewer(page).locator("#now")).toContainText("src/next.ts");
  await at("t-b").click();
  await expect(viewer(page).locator("#of")).toHaveText(/feat-sidebar$/);
  await expect(viewer(page).locator("#now")).toContainText("no file");
  const documents = await pages.documents();

  await page.getByTestId("top-bar-back").click();
  await expect(viewer(page).locator("#now")).toContainText("src/next.ts");
  // What the page sets is no step of its own: the one before is the tab before.
  await viewer(page).locator("#sides").click();
  await expect(viewer(page).locator("#now")).toContainText("HEAD, index");
  await page.getByTestId("top-bar-back").click();
  await expect(at("t-s-1")).toHaveAttribute("data-active");
  await page.getByTestId("top-bar-forward").click();
  await expect(viewer(page).locator("#now")).toHaveText("HEAD, index, src/next.ts");
  await page.getByTestId("top-bar-forward").click();
  await expect(viewer(page).locator("#of")).toHaveText(/feat-sidebar$/);
  expect(await pages.documents()).toBe(documents);
});

test("a thread's words are in the app's band above the page, and stay while the built-in stands in", async ({ page }) => {
  await nativePages(page);
  await openApp(page);
  await row(page, "s:s-1").click();
  await run("diff.open", { path: `${CF}/README.md`, title: "Read me", note: "Only the first part", hide: "compare" });
  await expect(viewer(page).locator("#now")).toContainText("without compare");
  const band = page.getByTestId("diff-model-band");
  await expect(band).toContainText("Only the first part");
  await expect(diffTab(page)).toHaveText("Read me");
  const [over, under] = [await band.boundingBox(), await page.locator(SHOWN_PAGE).boundingBox()];
  expect((over?.y ?? 0) + (over?.height ?? 0)).toBeLessThanOrEqual((under?.y ?? 0) + 1);

  // The chosen page cannot run: the Diff tabs' built-in draws the tab, under the same band.
  const builtIn = page.locator('[data-testid="plugin-surface"][data-built-in][data-kind="plugin.diff-viewer.diff"]');
  await disk("plugin.json", "{");
  await invokeAs("", "plugin.restart", { plugin: "side-viewer" });
  await expect(builtIn).toBeVisible();
  await expect(band).toHaveCount(1);
  await disk("plugin.json", MANIFEST);
  await invokeAs("", "plugin.restart", { plugin: "side-viewer" });
  await expect(builtIn).toHaveCount(0);

  await page.getByTestId("diff-reveal").click();
  await expect(viewer(page).locator("#now")).not.toContainText("without");
});

test("a pull request's Diff button opens the viewer chosen for the Diff tabs", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  const frame = await openPrPageBeside(page, 142, 760);
  const pane = paneOf(page, PR_PANE);
  await diffButton(frame).click();
  await expect(pane.locator('[data-testid="shell-tab"][data-kind="prdiff"][data-active]')).toContainText("Diff #142");
  // The Pull Requests page beside is a page too: the viewer is the one in this pane.
  const shown = await pageIn(page, PR_PANE);
  await expect(shown.locator("#of")).toHaveText(/#142$/);
  await expect(pane.getByTestId("pr-diff")).toHaveCount(0);
  await expect(shown.locator("#files")).toContainText("diff --git a/");
  await shown.locator("#file").click();
  await expect(shown.locator("#now")).toContainText("src/next.ts");
  await expect(shown.locator("#failed")).toBeEmpty();
});

test("a pull request's Diff button asks for its diff ahead as the pointer presses it, so that the viewer's document loads before the click", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  const frame = await openPrPageBeside(page, 142, 760);
  // What the pages told the window, as the native views do (cf-page-view): the reads ahead, and whether a press came with each.
  await page.evaluate(() => {
    const heard: { command: unknown; args: unknown; press: number }[] = [];
    (window as unknown as { heard: typeof heard }).heard = heard;
    addEventListener("cf-page-view", (e) => {
      const { packet, press } = (e as CustomEvent<{ packet: { type: string; json?: string }; press: number }>).detail;
      if (packet.type !== "message" || !packet.json) return;
      const msg = JSON.parse(packet.json) as { type?: string; command?: unknown; args?: unknown };
      if (msg.type === "cf:view:prefetch") heard.push({ command: msg.command, args: msg.args, press });
    });
  });
  const heard = () => page.evaluate(() => (window as unknown as { heard: { command: unknown; args: { head?: string; base?: string }; press: number }[] }).heard
    .filter((one) => one.command === "diff.get").map((one) => ({ head: !!one.args.head, base: !!one.args.base, pressed: one.press > 0 })));
  const button = await diffButton(frame).boundingBox();
  if (!button) throw new Error("no Diff button");
  await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
  await page.mouse.down();
  await expect.poll(heard).toContainEqual({ head: true, base: true, pressed: true });
  await page.mouse.up();
  await expect(paneOf(page, PR_PANE).locator('[data-testid="shell-tab"][data-kind="prdiff"][data-active]')).toContainText("Diff #142");
});
