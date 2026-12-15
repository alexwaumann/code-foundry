import { expect, test, type Page } from "@playwright/test";
import { MOCK_TOKEN } from "../playwright.config";
import { CF, invokeAs, mockPost, mockUrl, openApp, resetMock, row } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * A plugin chosen as the file viewer, for what only the whole app shows: its document drawn in a
 * File tab, moved to a line by a transcript link without a reload, given the file of the next
 * tab, and the original in its place when the plugin fails or a thread asks for an edit. Which
 * tabs stay with the original, what a page is told and what it keeps are
 * src/components/files/FileView.test.tsx's, src/components/plugin/PluginPageBody.test.tsx's and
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
    if (model.path.endsWith("/bad.ts")) throw new Error("no such grammar");
    say("path", model.path);
    say("thread", model.threadId || "none");
    if (location && location.seq !== followed) { followed = location.seq; jumps++; }
    say("place", (location ? "line " + location.line : "no line") + ", jumps " + jumps);
    parent.postMessage({ shows: model.path }, "*");
  });
</script>`;

const file = (page: Page) => page.getByTestId("file-tab");
/** The document in view. */
const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]:not([style*="width: 0px"])');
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

/**
 * Watches every frame for a document in view, uncovered, that shows another file than the tab
 * it is in. A document says what it shows before it says that it has drawn it.
 */
async function watchForOldFiles(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const shows = new Map<MessageEventSource | null, string>();
    const wrong: string[] = [];
    Object.assign(window, { wrong });
    window.addEventListener("message", (e: MessageEvent<{ shows?: string } | null>) => { if (e.data?.shows) shows.set(e.source, e.data.shows); });
    const look = () => {
      const tab = document.querySelector('[data-native-page="ready"]')?.closest("section[data-pane-id]")?.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
      const frame = document.querySelector<HTMLIFrameElement>('[data-testid="native-page"]:not([style*="width: 0px"])');
      const shown = frame && shows.get(frame.contentWindow);
      if (tab && shown && !tab.includes(shown.split("/").at(-1) ?? "")) wrong.push(`${shown} in ${tab}`);
      requestAnimationFrame(look);
    };
    look();
  });
  return () => page.evaluate(() => (window as unknown as { wrong: string[] }).wrong);
}

test("the files of a pane share two documents, and none is seen with another's tab", async ({ page }) => {
  for (const name of ["one", "two", "three", "four", "bad"]) await mockPost(`fs/write?path=${encodeURIComponent(`${CF}/src/${name}.ts`)}&text=x`);
  const pages = await nativePages(page);
  await openApp(page);
  await row(page, "s:s-r1").click();
  const oldFiles = await watchForOldFiles(page);
  const at = (name: string) => `${CF}/src/${name}.ts`;
  const tab = (name: string) => page.getByRole("tab", { name: `${name}.ts` });
  for (const name of ["one", "two"]) {
    await run("s-r1", "view.panel.file", { path: at(name) });
    await expect(viewer(page).locator("#path")).toHaveText(at(name));
  }
  const documents = await pages.documents();
  for (const name of ["three", "four"]) {
    await run("s-r1", "view.panel.file", { path: at(name) });
    await expect(viewer(page).locator("#path")).toHaveText(at(name));
  }
  await expect(page.getByTestId("native-page")).toHaveCount(2);
  // Back to the last one, which still has its document, and to one that has none now.
  for (const name of ["three", "one"]) {
    await tab(name).click();
    await expect(viewer(page).locator("#path")).toHaveText(at(name));
  }
  // Faster than a page can open.
  await page.evaluate(() => {
    const tabs = [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
    for (const name of ["two", "four", "two", "three", "two"]) tabs.find((t) => t.textContent.includes(name))?.click();
  });
  await expect(viewer(page).locator("#path")).toHaveText(at("two"));
  await expect(page.getByRole("status", { name: "Loading view" })).toHaveCount(0);
  expect(await pages.documents()).toBe(documents);
  expect(await oldFiles()).toEqual([]);

  // A file that the page cannot show is the viewer's, and the next one is the page's again.
  await run("s-r1", "view.panel.file", { path: at("bad") });
  await tab("bad").click();
  await expect(page.getByTestId("page-failure")).toContainText("no such grammar");
  await expect(file(page)).toHaveAttribute("data-path", at("bad"));
  await tab("one").click();
  await expect(viewer(page).locator("#path")).toHaveText(at("one"));

  // Another package takes none of them over, though it starts during a switch.
  await disk("ui/index.html", PAGE.replace('id="path">', 'id="path" title="new">'));
  await Promise.all([invokeAs("", "plugin.restart", { name: "place-viewer" }), tab("three").click()]);
  await expect(viewer(page).locator("#path[title=new]")).toHaveText(at("three"));
  await tab("two").click();
  await expect(viewer(page).locator("#path[title=new]")).toHaveText(at("two"));
  expect(await oldFiles()).toEqual([]);
});
