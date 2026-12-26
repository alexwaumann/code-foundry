import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { CF, mockPost, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openShellApp, paneNode, seedLayout, threadTab } from "./shell";

/**
 * A trusted HTML file opens a plugin's view with cf.invoke("plugin.open"), naming the plugin, and
 * cf.run of the name points it there: the whole app, from the frame's click to the plugin's tab.
 * Which plugin a page may name is internal/store/plugin navigation_test.go's.
 */

const FILE = `<!doctype html><script src="/cf/v1/bridge.js"></script>
<button id="invoke">Invoke</button><button id="run">Run</button><output></output>
<script>
  const say = (r) => { document.querySelector("output").textContent = r.ok ? "" : r.code + ": " + r.error; };
  const target = { plugin: "boards", view: "board" };
  document.getElementById("invoke").onclick = async () => say(await cf.invoke("plugin.open", target));
  document.getElementById("run").onclick = async () => say(await cf.run("plugin.open", target));
</script>`;

async function openFile(page: Page) {
  const path = "/Users/dev/notes/links.html";
  await mockPost(`fs/write?path=${encodeURIComponent(path)}&text=${encodeURIComponent(FILE)}`);
  await seedLayout(paneNode("p-1", [threadTab("s-1"), { id: "t-page", kind: "file", thread: "s-1", title: "Links", params: { project: "repo-cf", base: CF, path } }], "t-page"));
  await openShellApp(page);
  // Trusting it loads the page again, and a click on the first load is answered untrusted. Mark
  // the untrusted load, and wait until the trusted one has taken its place.
  const frame = page.frameLocator('[data-testid="file-html-frame"]');
  await frame.locator("body").evaluate((b) => {
    b.setAttribute("data-untrusted-load", "");
  });
  await page.getByTestId("page-trust").click();
  await page.getByRole("button", { name: "Trust page", exact: true }).click();
  await expect(frame.locator("body:not([data-untrusted-load])")).toHaveCount(1);
  return frame;
}

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
  await devPlugin("/Users/dev/src/boards", {
    "ui/index.html": "<!doctype html><p>Board</p>",
    "plugin.json": JSON.stringify({ name: "boards", displayName: "Boards", version: "0.1.0", protocol: 2, surfaces: [{ id: "board", title: "Board", scope: "global", entry: "ui/index.html" }] }),
  });
});

test("a trusted HTML file opens a plugin's view with cf.invoke, and cf.run of it says so", async ({ page }) => {
  const shown = await openFile(page);
  await shown.getByRole("button", { name: "Run" }).click();
  await expect(shown.locator("output")).toContainText('cf.invoke("plugin.open", …), naming the plugin in its plugin argument');
  await expect(page.getByRole("tab", { name: "Board" })).toHaveCount(0);
  await shown.getByRole("button", { name: "Invoke" }).click();
  // The click takes the user to the view.
  await expect(page.getByRole("tab", { name: "Board" })).toHaveAttribute("aria-selected", "true");
});
