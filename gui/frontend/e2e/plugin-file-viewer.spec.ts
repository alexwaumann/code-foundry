import { expect, test, type Page } from "@playwright/test";
import { MOCK_TOKEN } from "../playwright.config";
import { CF, invokeAs, mockPost, mockUrl, openApp, resetMock, row } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * A plugin chosen as the file viewer, for what only the whole app shows: its document drawn in a
 * File tab, moved to a line by a transcript link without a reload, and the original in its place
 * when the plugin fails or a thread asks for an edit. Which tabs stay with the original, what a
 * page is told and what it keeps are src/components/files/FileView.test.tsx's and
 * src/pagelib/target.test.tsx's.
 */

const DIR = "/Users/dev/src/place-viewer";
const FILE = `${CF}/src/app.ts`;
const MANIFEST = JSON.stringify({
  name: "place-viewer",
  displayName: "Place Viewer",
  version: "0.1.0",
  protocol: 1,
  uiVersion: 2,
  surfaces: [{ id: "file", title: "File", icon: "file", scope: "file", provides: "file", entry: "ui/index.html" }],
});
const PAGE = `<p id="path"></p><p id="thread"></p><p id="place"></p><script>
  let followed = null, jumps = 0;
  const say = (id, text) => { document.getElementById(id).textContent = text; };
  cfView.subscribe(({ model, location }) => {
    say("path", model.path);
    say("thread", model.threadId || "none");
    if (location && location.seq !== followed) { followed = location.seq; jumps++; }
    say("place", (location ? "line " + location.line : "no line") + ", jumps " + jumps);
  });
</script>`;

const file = (page: Page) => page.getByTestId("file-tab");
const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]');
const link = (page: Page) => page.getByTestId("thread-pane").locator('[data-testid="path-chip"][data-path="src/app.ts"]');

async function disk(path: string, text: string): Promise<void> {
  await mockPost(`fs/write?path=${encodeURIComponent(`${DIR}/${path}`)}&text=${encodeURIComponent(text)}`);
}

async function run(thread: string, name: string, args: Record<string, string>): Promise<void> {
  const { ok, message } = await invokeAs(thread, name, args);
  expect(ok, message).toBe(true);
}

test.beforeEach(async () => {
  await resetMock();
  await mockPost("thread?state=idle"); // s-r1; its answer links `src/app.ts:12`
  await disk("ui/index.html", PAGE);
  await disk("plugin.json", MANIFEST);
  // As `plugin dev` with its question answered.
  const res = await fetch(`${mockUrl}/codefoundry.v1.PluginService/Dev`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${MOCK_TOKEN}` },
    body: JSON.stringify({ path: DIR, consent: true }),
  });
  expect(res.ok, await res.text()).toBe(true);
  await mockPost("settings/external?plugins.file_view=plugin.place-viewer.file");
});

test("the chosen plugin draws a file, and a transcript link moves it to a line in the same document", async ({ page }) => {
  const pages = await nativePages(page);
  await openApp(page);
  await row(page, "s:s-r1").click();
  await run("s-r1", "view.panel.file", { path: FILE });

  await expect(viewer(page).locator("#path")).toHaveText(FILE);
  await expect(viewer(page).locator("#thread")).toHaveText("s-r1");
  await expect(viewer(page).locator("#place")).toHaveText("no line, jumps 0");
  await expect(file(page)).toHaveCount(0);
  // Counted from here: React's StrictMode, on in this build, mounts the first one twice.
  const documents = await pages.documents();

  await link(page).click();
  await expect(viewer(page).locator("#place")).toHaveText("line 12, jumps 1");
  await link(page).click();
  await expect(viewer(page).locator("#place")).toHaveText("line 12, jumps 2");
  expect(await pages.documents()).toBe(documents);
});

test("the original takes the tab while the plugin fails and for a thread's edit request", async ({ page }) => {
  await nativePages(page);
  await openApp(page);
  await row(page, "s:s-r1").click();
  await link(page).click();
  await expect(viewer(page).locator("#place")).toHaveText("line 12, jumps 1");

  await disk("plugin.json", "{");
  await invokeAs("", "plugin.restart", { name: "place-viewer" });
  await expect(file(page)).toHaveAttribute("data-path", FILE);
  await expect(page.getByTestId("native-page")).toHaveCount(0);

  await disk("plugin.json", MANIFEST);
  await invokeAs("", "plugin.restart", { name: "place-viewer" });
  await expect(viewer(page).locator("#place")).toHaveText("line 12, jumps 1");
  await expect(file(page)).toHaveCount(0);

  await run("s-r1", "view.panel.file", { path: FILE, edit: "true", line: "3", note: "Name it" });
  await expect(page.getByTestId("file-request")).toContainText("Name it");
  await expect(page.getByTestId("native-page")).toHaveCount(0);
});
