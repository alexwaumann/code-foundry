import { expect, test, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { CF, invocations, mockPost, openApp, resetMock, row, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, seedLayout, threadTab } from "./shell";

/**
 * A page written for an earlier bridge, in a real frame: the notice above it once it asks for
 * something, its action refused until the user dismisses that, and the notice gone for good. What
 * the host refuses and when is src/stores/bridgeHost.test.ts's, what Ask Claude writes
 * src/components/page/PageUpdate.test.tsx's. SHOTS=<dir> saves the notice in each place, in
 * both schemes.
 */

const BODY = `<body style="margin:0;padding:20px;font:14px system-ui;background:var(--cf-canvas);color:var(--cf-text)">
<h2 style="margin:0 0 8px">Team board</h2>
<p style="color:var(--cf-text-muted)">Threads to look at today.</p>
<p><button id="read">Load threads</button> <button id="notify">Notify</button> <output id="out"></output></p>`;

/** A page that loads the script at the address without a number. */
const FRAMED = `<!doctype html><link rel="stylesheet" href="/cf/theme.css"><script src="/cf/bridge.js"></script>${BODY}
<script>
  const out = document.getElementById("out");
  document.getElementById("read").onclick = async () => { const r = await cf.read("thread.list", {}); out.textContent = r.ok ? "read" : r.code; };
  // Its one action, which the app holds back until the user dismisses the notice.
  document.getElementById("notify").onclick = () => cf.invoke("notification.post", { title: "Board", toast: true }).then((r) => { out.textContent = r.ok ? "notified" : r.code; });
</script>`;

/** A self-contained page whose first line has no number. */
const SELF_CONTAINED = `<!-- cf:artifact --><!doctype html>${BODY}
<script>
  const out = document.getElementById("out");
  document.getElementById("read").onclick = async () => { const r = await cfView.read("thread.list", {}); out.textContent = r.ok ? "read" : r.code; };
</script>`;

const write = (path: string, text: string) => mockPost(`fs/write?path=${encodeURIComponent(path)}&text=${encodeURIComponent(text)}`);

/**
 * The file in a tab beside thread s-1, trusted. `framed`: the untrusted page is shown in a frame
 * already (a self-contained one is not, until it is trusted).
 */
async function openTab(page: Page, path: string, framed = true): Promise<void> {
  await seedLayout(paneNode("p-1", [threadTab("s-1"), { id: "t-page", kind: "file", thread: "s-1", title: "Board", params: { project: "repo-cf", base: CF, path } }], "t-page"));
  await openShellApp(page);
  // Trusting it loads the page again. Mark the untrusted load first, and wait until the new one
  // is in: a click on the first one's button is answered untrusted, and the new one takes over.
  const frame = page.frameLocator('[data-testid="file-html-frame"]');
  if (framed) {
    await frame.locator("body").evaluate((b) => {
      b.setAttribute("data-untrusted-load", "");
    });
  }
  await page.getByTestId("page-trust").click();
  await page.getByRole("button", { name: "Trust page", exact: true }).click();
  if (framed) await expect(frame.locator("body:not([data-untrusted-load])")).toHaveCount(1);
}

const notice = (page: Page) => page.getByTestId("page-update");
const dismiss = (within: Locator) => within.getByRole("button", { name: "Dismiss and turn its actions on" });

async function asks(page: Page, shown: FrameLocator): Promise<void> {
  await expect(shown.locator("#read")).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await shown.locator("#read").click();
  await expect(shown.locator("#out")).toHaveText("read");
  await expect(notice(page)).toBeVisible();
}

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

test("an old page in a tab runs its action once the user said it works, and is not asked about again", async ({ page }) => {
  const path = "/Users/dev/notes/board.html";
  await write(path, FRAMED);
  await openTab(page, path);
  const shown = page.frameLocator('[data-testid="file-html-frame"]');
  await asks(page, shown);
  await shown.locator("#notify").click();
  await expect(shown.locator("#out")).toHaveText("unavailable");
  expect((await invocations()).filter((i) => i.name === "notification.post")).toEqual([]);

  await dismiss(notice(page)).click();
  await expect(notice(page)).toHaveCount(0);
  await shown.locator("#notify").click();
  await expect(shown.locator("#out")).toHaveText("notified");

  await page.reload();
  const again = page.frameLocator('[data-testid="file-html-frame"]');
  await again.locator("#read").click();
  await expect(again.locator("#out")).toHaveText("read");
  await expect(notice(page)).toHaveCount(0);
});

test("an old self-contained page has the notice too", async ({ page }) => {
  await nativePages(page);
  const path = "/Users/dev/notes/self.html";
  await write(path, SELF_CONTAINED);
  await openTab(page, path, false);
  await asks(page, page.frameLocator('[data-testid="native-page"]'));
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`page update shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/page-update-${name}-${scheme}.png` });

    test("in a tab, before and after the user dismissed it", async ({ page }) => {
      const path = "/Users/dev/notes/board.html";
      await write(path, FRAMED);
      await openTab(page, path);
      const shown = page.frameLocator('[data-testid="file-html-frame"]');
      await asks(page, shown);
      await shot(page, "tab");
      await dismiss(notice(page)).click();
      await expect(notice(page)).toHaveCount(0);
      await shot(page, "tab-dismissed");
    });

    test("a self-contained page in a tab", async ({ page }) => {
      await nativePages(page);
      const path = "/Users/dev/notes/self.html";
      await write(path, SELF_CONTAINED);
      await openTab(page, path, false);
      await asks(page, page.frameLocator('[data-testid="native-page"]'));
      await shot(page, "self-contained");
    });

    test("in the viewer a thread's page opens in", async ({ page }) => {
      const path = `${CF}/docs/bridge.html`;
      await mockPost("thread?state=bridge");
      await write(path, FRAMED);
      await mockPost(`page?path=${encodeURIComponent(path)}&artifact=generated-bridge`);
      await openApp(page);
      await row(page, "s:s-r1").click();
      await page.getByTestId("thread-html-row").first().click();
      const box = page.getByTestId("thread-html-lightbox");
      await asks(page, box.frameLocator('[data-testid="thread-html-lightbox-frame"]'));
      await expect(box.getByTestId("page-update")).toBeVisible();
      await shot(page, "viewer");
    });
  });
}
