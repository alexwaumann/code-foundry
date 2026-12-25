import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { resetMock, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, seedLayout, threadTab } from "./shell";

/**
 * A plugin's page in a plain browser (src/components/page/browserPageViews.ts), as `make drive`
 * and these specs draw it, for what only a browser shows: that the page learns nothing of the
 * shell's address, which has the daemon's token, and that its own code cannot pass for the user's
 * input, which an action needs. What the shell believes of a frame is browserPageViews.test.ts's.
 */

const PLUGIN = `<!doctype html><button>Rename</button><output></output><script type="module">
  import { view } from "@cf/view";
  const button = document.querySelector("button"), out = document.querySelector("output");
  const rename = async (name) => {
    const { error } = await view.invoke("thread.rename", { name });
    out.textContent = error ? "refused: " + error : "renamed " + name;
  };
  button.onclick = () => { void rename("By hand"); };
  // All the page's own code could do to pass for input: a made-up relay packet, events of its own, a click.
  window.forge = () => {
    parent.postMessage({ cfRelay: "0".repeat(32), type: "input" }, "*");
    window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "a" }));
    void rename("Forged");
  };
  await fetch(new URL("asked", location.href)).catch(() => undefined);
  document.body.dataset.ready = "";
</script>`;

const MANIFEST = JSON.stringify({ name: "renamer", displayName: "Renamer", version: "0.1.0", protocol: 2, surfaces: [{ id: "name", title: "Name", scope: "thread", entry: "ui/index.html" }] });

const frame = (page: Page) => page.frameLocator('[data-testid="native-page"]');

test.beforeEach(async ({ page }) => {
  await resetMock();
  await threadsOpenAsTabs();
  await nativePages(page);
  await devPlugin("/Users/dev/src/renamer", { "ui/index.html": PLUGIN, "plugin.json": MANIFEST });
});

async function openPage(page: Page) {
  await seedLayout(paneNode("p-1", [threadTab("s-1"), { id: "t-page", kind: "plugin.renamer.name", thread: "s-1", title: "Page", params: {} }], "t-page"));
  await openShellApp(page);
  await expect(frame(page).locator("body[data-ready]")).toBeAttached();
}

test("the page's frame is of no origin, and neither it nor its requests name the shell's address", async ({ page }) => {
  const referrers: string[] = [];
  page.on("request", (r) => { if (r.frame() !== page.mainFrame()) referrers.push(r.headers().referer ?? ""); });
  await openPage(page);
  expect(page.url()).toContain("token=");
  const seen = await frame(page).locator("body").evaluate(() => ({ origin, referrer: document.referrer, href: location.href }));
  expect(seen).toMatchObject({ origin: "null", referrer: "" });
  expect(seen.href).not.toContain("token");
  expect(referrers.length).toBeGreaterThan(0);
  expect(referrers.filter((r) => r.includes("token"))).toEqual([]);
});

test("an action needs the user's input in the page: a click is, what its own code makes is not", async ({ page }) => {
  // No input has reached the page yet.
  await openPage(page);
  await frame(page).locator("body").evaluate(() => { (window as unknown as { forge: () => void }).forge(); });
  await expect(frame(page).locator("output")).toContainText("refused: this runs only within 2 s of a click or key press in the page");
  await frame(page).getByRole("button", { name: "Rename" }).click();
  await expect(frame(page).locator("output")).toHaveText("renamed By hand");
});
