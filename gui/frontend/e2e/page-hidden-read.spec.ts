import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { CF, mockPost, resetMock, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, seedLayout, tabOfKind, threadTab } from "./shell";

/**
 * A page that hears of a change behind another tab and reads what changed: the read waits until the
 * tab is in view, and the page is never told of it. The whole app for the two ways that a page is
 * drawn, a plugin's and a trusted HTML file's; the rules are src/pagelib/view.test.tsx's.
 */

const PAGE = `<!-- cf:artifact v1 --><!doctype html><p id="heard">0</p><p id="files"></p><p id="failed"></p><script>
  const $ = (id) => document.getElementById(id);
  const at = { project: "repo-cf", worktree: ${JSON.stringify(CF)} };
  cfView.watch("diff.get", at, async (changes) => {
    $("heard").textContent = Number($("heard").textContent) + 1;
    const list = await cfView.read("diff.get", at);
    if (list.ok) $("files").textContent = list.data.items.map(({ path }) => path).join(", ");
    else $("failed").textContent += list.error;
  }, { select: ["etag"] });
</script>`;

const write = (path: string, text: string) => mockPost(`fs/write?path=${encodeURIComponent(path)}&text=${encodeURIComponent(text)}`);

/** Thread s-1's tab and the page's beside it in one pane, the page's shown. */
async function openBeside(page: Page, kind: string, params: Record<string, string>): Promise<void> {
  await seedLayout(paneNode("p-1", [threadTab("s-1"), { id: "t-page", kind, thread: "s-1", title: "Page", params }], "t-page"));
  await openShellApp(page);
}

async function changeBehind(page: Page, kind: string): Promise<void> {
  const reads: string[] = [];
  page.on("request", (r) => {
    // A page's one-shot read is Invoke with the page, by the read's name.
    if (r.url().endsWith("CommandService/Invoke") && r.postDataBuffer()?.includes("diff.get")) reads.push(r.url());
  });
  const shown = page.frameLocator('[data-testid="native-page"]');
  await expect(shown.locator("#files")).toContainText("README.md");
  const heard = Number(await shown.locator("#heard").textContent());
  reads.length = 0;

  await tabOfKind(page, "thread").click();
  await expect(page.locator(`[data-testid="shell-tab"][data-kind="${kind}"][data-active]`)).toHaveCount(0);
  await write(`${CF}/written.ts`, "export {};\n");
  await expect(shown.locator("#heard")).not.toHaveText(String(heard));
  expect(reads).toEqual([]);
  await expect(shown.locator("#files")).not.toContainText("written.ts");

  await tabOfKind(page, kind).click();
  await expect(shown.locator("#files")).toContainText("written.ts");
  await expect(shown.locator("#failed")).toBeEmpty();
  // However often it asked for the same behind the tab, it is read once.
  expect(reads).toHaveLength(1);
}

test.beforeEach(async ({ page }) => {
  await resetMock();
  await threadsOpenAsTabs();
  await nativePages(page);
});

test("a plugin's page reads what changed behind another tab once it is in view", async ({ page }) => {
  await devPlugin("/Users/dev/src/side-viewer", {
    "ui/index.html": PAGE,
    "plugin.json": JSON.stringify({ name: "side-viewer", displayName: "Side Viewer", version: "0.1.0", protocol: 2, surfaces: [{ id: "diff", title: "Changes", scope: "worktree", provides: "diff", entry: "ui/index.html" }] }),
  });
  await mockPost("settings/external?plugins.diff_view=plugin.side-viewer.diff");
  await openBeside(page, "diff", { project: "repo-cf", worktree: CF });
  await changeBehind(page, "diff");
});

test("a trusted HTML page reads what changed behind another tab once it is in view", async ({ page }) => {
  const path = "/Users/dev/notes/changes.html";
  await write(path, PAGE);
  await openBeside(page, "file", { project: "repo-cf", base: CF, path });
  await page.getByTestId("page-trust").click();
  await page.getByRole("button", { name: "Trust page", exact: true }).click();
  await changeBehind(page, "file");
});
