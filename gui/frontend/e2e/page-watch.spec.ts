import { expect, test, type Page } from "@playwright/test";
import { CF, mockPost, mockUrl, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openShellApp, paneNode, seedLayout, tabOfKind, threadTab } from "./shell";

/**
 * cf.read and cf.watch of a page in a real frame, through the real /cf/bridge.js: a page of two
 * files that follows a pull request and a file. What each call answers, and which watches are one,
 * are src/lib/cfBridgeScript.test.ts's and src/stores/bridgeHostResources.test.ts's.
 */

const PAGE = "/Users/dev/notes/live/index.html";
const NOTE = "/Users/dev/notes/live/note.txt";
const MAIN = `<!doctype html><script src="/cf/bridge.js"></script>
<p id="checks"></p><p id="again"></p><p id="heard">0</p><p id="size"></p><p id="read"></p><script src="live.js"></script>`;
const SCRIPT = `
  const $ = (id) => document.getElementById(id);
  const pr = { repo: "alexwaumann/code-foundry", number: 145 };
  const checks = { select: ["detail.pullRequest.checks.state"] };
  const show = (id) => (r) => { $(id).textContent = r.ok ? JSON.stringify(r.data) : r.code + ": " + r.error; };
  cf.watch("pr.detail", pr, (r) => { show("checks")(r); $("heard").textContent = Number($("heard").textContent) + 1; }, checks);
  cf.watch("pr.detail", { number: pr.number, repo: pr.repo }, show("again"), checks);
  cf.watch("file.stat", { path: ${JSON.stringify(NOTE)} }, show("size"), { select: ["size"] });
  cf.read("pr.detail", pr, { select: ["detail.pullRequest.number"] }).then(show("read"));
`;

const write = (path: string, text: string) => mockPost(`fs/write?path=${encodeURIComponent(path)}&text=${encodeURIComponent(text)}`);
/** The streams of pages' watches: one for a page, however many it has. */
const watches = async () => ((await (await fetch(`${mockUrl}/__mock/streams`)).json()) as Record<string, number>)["PageService/WatchArtifactResources"] ?? 0;

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
  await write(PAGE, MAIN);
  await write(PAGE.replace("index.html", "live.js"), SCRIPT);
  await write(NOTE, "four");
});

/** Thread s-1's tab and the page's in one pane, the page's shown. */
async function openPage(page: Page) {
  await seedLayout(paneNode("p-1", [threadTab("s-1"), { id: "t-page", kind: "file", thread: "s-1", title: "Page", params: { project: "repo-cf", base: CF, path: PAGE } }], "t-page"));
  await openShellApp(page);
  return page.frameLocator('[data-testid="file-html-frame"]');
}

test("a trusted page of several files follows the fields it selects while it is on screen, and an untrusted one gets nothing", async ({ page }) => {
  const inner = await openPage(page);
  for (const id of ["checks", "size", "read"]) await expect(inner.locator(`#${id}`)).toHaveText("unavailable: this page is not trusted to use Code Foundry");
  expect(await watches()).toBe(0);

  await page.getByTestId("page-trust").click();
  await page.getByRole("button", { name: "Trust page", exact: true }).click();
  await expect(inner.locator("#read")).toHaveText('{"detail":{"pullRequest":{"number":145}}}');
  await expect(inner.locator("#size")).toHaveText('{"size":4}');
  await expect(inner.locator("#checks")).toContainText("CHECK_ROLLUP_STATE_FAILURE");
  await expect.poll(watches).toBe(1);

  await mockPost("gh/pr-checks?number=145&state=success");
  for (const id of ["checks", "again"]) await expect(inner.locator(`#${id}`)).toHaveText('{"detail":{"pullRequest":{"checks":{"state":"CHECK_ROLLUP_STATE_SUCCESS"}}}}');
  // Another field of the same pull request is no news to it; the file after it is.
  const heard = await inner.locator("#heard").textContent();
  await mockPost("gh/pr-comment?number=145&body=hello");
  await write(NOTE, "longer");
  await expect(inner.locator("#size")).toHaveText('{"size":6}');
  await expect(inner.locator("#heard")).toHaveText(heard ?? "");

  // Behind another tab the page is unloaded and its watches end; shown again it has them anew.
  await tabOfKind(page, "thread").click();
  await expect.poll(watches).toBe(0);
  await write(NOTE, "four");
  await tabOfKind(page, "file").click();
  await expect(inner.locator("#size")).toHaveText('{"size":4}');
  await expect.poll(watches).toBe(1);
});
