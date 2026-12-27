import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { resetMock, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, seedLayout, tabOfKind, threadTab } from "./shell";

/**
 * A plugin's page in a plain browser (src/components/page/browserPageViews.ts), as `make drive`
 * and these specs draw it, for what only a browser shows: that the page learns nothing of the
 * shell's address, which has the daemon's token, and that its own code cannot pass for the user's
 * input, which an action needs, nor for the user's keys. What the shell believes of a frame is
 * browserPageViews.test.ts's, and which chords a page runs is keys/frameKeys.test.ts's.
 */

const PLUGIN = `<!doctype html><button>Rename</button><output></output><input aria-label="Note"><script type="module">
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
  // The SDK's port, as the page's own code can take it as the SDK sends on it, and a chord sent on
  // it that no key made.
  const send = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (...args) { window.hostPort = this; return send.apply(this, args); };
  window.forgeChord = (key) => {
    window.hostPort?.postMessage({ type: "cf:chord", key, code: "Key" + key.toUpperCase(), meta: true, ctrl: false, alt: false, shift: false });
    return !!window.hostPort;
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

test("a chord pressed in the page runs as it does in the shell; one the page's own code sends runs only what a page may", async ({ page }) => {
  await openPage(page);
  await frame(page).getByRole("button", { name: "Rename" }).click();
  await expect(frame(page).locator("output")).toHaveText("renamed By hand");
  // ⌘T opens a terminal, which no page may make the app do by itself (keys/frameKeys.ts).
  expect(await frame(page).locator("body").evaluate(() => (window as unknown as { forgeChord: (key: string) => boolean }).forgeChord("t"))).toBe(true);
  // Answered after the shell took the chord: it took that first.
  await frame(page).getByRole("button", { name: "Rename" }).click();
  await expect(frame(page).locator("output")).toHaveText("renamed By hand");
  await expect(tabOfKind(page, "terminal")).toHaveCount(0);
  await frame(page).locator("output").click();
  await page.keyboard.press("Meta+t");
  await expect(tabOfKind(page, "terminal")).toHaveCount(1);
});

test("cmd held alone in the page shows the thread numbers, as in the shell, until it is let go", async ({ page }) => {
  await openPage(page);
  await frame(page).getByRole("button", { name: "Rename" }).click();
  await page.keyboard.down("Meta");
  await expect(page.getByTestId("jump-hint").first()).toBeVisible();
  await page.keyboard.up("Meta");
  await expect(page.getByTestId("jump-hint")).toHaveCount(0);
  // Not for a chord: cmd with another key hides them at once.
  await page.keyboard.down("Meta");
  await expect(page.getByTestId("jump-hint").first()).toBeVisible();
  await page.keyboard.press("Shift");
  await expect(page.getByTestId("jump-hint")).toHaveCount(0);
  await page.keyboard.up("Meta");
});

test("a chord pressed in the page leaves the keyboard there: one pressed twice in quick succession runs twice, and typing goes on in the page", async ({ page }) => {
  await openPage(page);
  const note = frame(page).getByRole("textbox", { name: "Note" });
  await note.click();
  // Zoom moves no focus. (cmd+B would: the list it opens, or the thread's prompt, takes the keyboard.)
  await page.keyboard.press("Meta+Equal");
  await page.keyboard.press("Meta+Equal");
  // The zoom itself is the host's: a browser only records the percent.
  await expect(page.locator("html")).toHaveAttribute("data-zoom", "125");
  await page.keyboard.type("x");
  await expect(note).toHaveValue("x");
});
