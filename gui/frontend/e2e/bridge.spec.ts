import { expect, test, type Frame, type Page } from "@playwright/test";
import { CF, invocations, mockPost, mockUrl, openApp, resetMock, row } from "./fixtures";

/**
 * The bridge: mock/bridge-page.html, shown inline by the scripted thread's "bridge" state
 * (mock/thread.ts, a working turn), loads /cf/v1/bridge.js (the daemon's script, served by
 * the mock) and calls Code Foundry through its frame's host.
 */

test.beforeEach(async () => {
  await resetMock();
});

const card = (page: Page) => page.getByTestId("thread-html-lightbox");
const doc = (page: Page) => card(page).frameLocator('[data-testid="thread-html-lightbox-frame"]');

async function openBridgeThread(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1300, height: 900 });
  await mockPost("thread?state=bridge");
  await mockPost(`page?path=${encodeURIComponent(`${CF}/docs/bridge.html`)}&artifact=generated-bridge`);
  // The page's Archive asks only because s-1 is mid-turn: the daemon asks nothing of a thread
  // putting itself away mid-turn (waitsForTurn), so the page archives another thread.
  await mockPost("thread/status?id=s-1&status=busy");
  await mockPost("thread/hold?id=s-1");
  await openApp(page);
  await row(page, "s:s-r1").click();
  await page.getByTestId("thread-html-row").first().click();
  await expect(card(page)).toBeVisible();
  await expect(doc(page).locator("body")).toHaveAttribute("data-ready", "1");
}

interface Counters {
  hosts: number;
  subscriptions: number;
  posts: number;
}

/** The app's dev hook (stores/bridgeHost.ts): live hosts, their subscriptions, posts so far. */
const bridgeCounters = (page: Page): Promise<Counters> => page.evaluate(() => ({ ...((window as { __cfBridge?: Counters }).__cfBridge ?? { hosts: -1, subscriptions: -1, posts: -1 }) }));

test("a page in a thread is ready with its thread and its storage", async ({ page }) => {
  await openBridgeThread(page);
  await expect(doc(page).locator("#thread")).not.toHaveText("no thread");
  await expect(doc(page).locator("#thread")).not.toHaveText("…");
  // cf.storage, read from the daemon in cf:ready.
  await expect(doc(page).locator("#visits")).toHaveText("1");
});

test("a page reads and acts in the thread's context; the daemon's errors come back mapped", async ({ page }) => {
  await openBridgeThread(page);
  await doc(page).locator("#list").click();
  await expect(doc(page).locator("#list-out")).toHaveText(/^\{"threads":\d+\}$/);
  await doc(page).locator("#notify").click();
  await expect(doc(page).locator("#notify-out")).toHaveText(/^\{"windows":1\}$/);
  await expect(page.getByText("Hello from a page")).toBeVisible();
  const notify = (await invocations()).find((i) => i.name === "notification.post");
  // The CLI's context inside the thread: the thread and nothing else.
  expect(notify?.context).toMatchObject({ activeThreadId: "s-r1", activeView: "", activeProjectId: "", activeWorktreePath: "" });
  expect(notify?.args).toEqual({ level: "info", title: "Hello from a page", body: "Sent through the bridge", toast: "true" });
  await doc(page).locator("#missing").click();
  await expect(doc(page).locator("#error-out")).toHaveText(/^invalid: there is no command "no\.such\.verb"/);
  await doc(page).locator("#invalid").click();
  await expect(doc(page).locator("#error-out")).toHaveText(/^invalid: .*title/);
});

// A verb that asks: no declined, yes run confirmed, the page's title as the caller: src/stores/bridgeHost.test.ts
// ("asks before a verb that wants it…") and src/components/confirm/ConfirmDialog.test.tsx (the caller line); the
// real gesture through a frame is "the panel copy names the page…" below.

// file.write's rules (where, replacing by etag, the cap) are the daemon's: internal/command/commands_file_write_test.go.
test("a page's Export button writes a CSV of 200 KiB into its thread's checkout from the click, and shows the path", async ({ page }) => {
  await openBridgeThread(page);
  await doc(page).locator("#export").click();
  await expect(doc(page).locator("#export-out")).toHaveText(`Saved to ${CF}/rows.csv`);
  // The app shows where it went too (its actions: src/stores/pageSaved.test.ts).
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Saved rows.csv" });
  await expect(toast).toBeVisible();
  const saved = (await (await fetch(`${mockUrl}/__mock/fs/text?path=${encodeURIComponent(`${CF}/rows.csv`)}`)).json()) as { text: string | null };
  // Whole, through the frame's bridge and the relay (mock/bridge-page.html's rows).
  let rows = "id,name\n";
  for (let i = 0; rows.length < 200 * 1024; i++) rows += `s-${String(i)},"Fix stale PR badge, ""again"""\n`;
  expect(saved.text).toBe(rows);
  expect((await invocations()).filter((i) => i.name === "file.write").map((i) => i.confirmed)).toEqual([false]);
});

test("a watch delivers the value, then every change; closing the card lets go of everything", async ({ page }) => {
  await openBridgeThread(page);
  const rows = doc(page).locator("#rows");
  await expect(rows).not.toHaveText("–");
  const before = Number(await rows.textContent());
  expect(Number(await doc(page).locator("#events").textContent())).toBeGreaterThanOrEqual(1);
  await mockPost(`threads?project=repo-cf&count=2&status=idle&prefix=Bridge`);
  await expect(rows).toHaveText(String(before + 2));
  await expect.poll(async () => (await bridgeCounters(page)).subscriptions).toBe(1);
  // Close the card: its frame goes, and its host stops.
  await page.getByTestId("thread-html-close").click();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(async () => bridgeCounters(page)).toMatchObject({ hosts: 0, subscriptions: 0 });
  const posts = (await bridgeCounters(page)).posts;
  await mockPost(`threads?project=repo-cf&count=2&status=idle&prefix=After`);
  await page.waitForTimeout(400);
  expect((await bridgeCounters(page)).posts).toBe(posts);
});

// A call waiting on the app's confirm dialog, open or queued, not timing out: src/lib/cfBridgeScript.test.ts ("stops a run's clock while the app asks the user…", "settles a run that was waiting on the user…") and src/stores/bridgeHost.test.ts ("tells the page a call waits on the user…" and "has one question open per frame…").

test("a page that goes while its question is open takes the question with it, and the command never runs", async ({ page }) => {
  await openBridgeThread(page);
  await doc(page).locator("#archive").click();
  const dialog = page.getByTestId("confirm-dialog");
  await expect(dialog).toBeVisible();
  // The page reloads itself (the app's dialog is modal, so the user cannot close the card now).
  await doc(page).locator("body").evaluate(() => {
    location.reload();
  });
  await expect(dialog).toHaveCount(0);
  await expect(doc(page).locator("body")).toHaveAttribute("data-ready", "1");
  await page.waitForTimeout(400);
  expect((await invocations()).filter((i) => i.name === "thread.archive").map((i) => i.confirmed)).toEqual([false]);
});

test("storage is the daemon's: a fresh browser profile reads what the page stored", async ({ page, browser }) => {
  await openBridgeThread(page);
  await expect(doc(page).locator("#visits")).toHaveText("1");
  // A new context has no localStorage of the old one, as a relaunched app's frame has none.
  const fresh = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const again = await fresh.newPage();
    // The layout is the daemon's: the new window opens on the thread's tab the first one opened.
    await again.setViewportSize({ width: 1300, height: 900 });
    await openApp(again);
    await again.getByTestId("thread-html-row").click();
    await expect(doc(again).locator("#visits")).toHaveText("2");
  } finally {
    await fresh.close();
  }
});

// Only a browser fires pagehide as a frame is taken out. What the app does with such a write:
// src/stores/bridgeHost.test.ts and src/components/page/HtmlFrame.test.tsx.
test("what a page stores only as it goes is there when it is closed and opened again", async ({ page }) => {
  await openBridgeThread(page);
  await doc(page).locator("body").evaluate(() => {
    const { cf } = window as unknown as { cf: { storage: (prefix: string) => { set: (key: string, value: unknown) => void } } };
    window.addEventListener("pagehide", () => { cf.storage("tally").set("n", 41); });
  });
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await page.getByTestId("thread-html-row").first().click();
  await expect(doc(page).locator("#tally-n")).toHaveText("41");
});

test("storage survives a reload; a theme switch reaches the page without one", async ({ page }) => {
  await openBridgeThread(page);
  await expect(doc(page).locator("#visits")).toHaveText("1");
  // Closing and opening the card loads the page again.
  const pageRow = page.getByTestId("thread-html-row");
  await page.getByTestId("thread-html-close").click();
  await expect(card(page)).toHaveCount(0);
  await pageRow.click();
  await expect(doc(page).locator("body")).toHaveAttribute("data-ready", "1");
  await expect(doc(page).locator("#visits")).toHaveText("2");
  const scheme = await doc(page).locator("#theme").textContent();
  await page.emulateMedia({ colorScheme: scheme === "dark" ? "light" : "dark" });
  await expect(doc(page).locator("#theme")).toHaveText(scheme === "dark" ? "light" : "dark");
  // The bridge script applied it and acked: no reload, the same visit.
  await page.waitForTimeout(600);
  await expect(doc(page).locator("#visits")).toHaveText("2");
});

// A File tab on a page its thread did not show gets a bridge that refuses calls: src/components/page/usePageThread.test.tsx ("a file the thread never showed"), src/stores/bridgeHost.test.ts ("refuses every call without a thread"), src/lib/bridge.test.ts ("ready without a thread offers nothing"); the opaque frame in a browser is "a File tab page with no thread is opaque" below.

// The File tab of a page its thread showed having that thread's bridge: "the panel copy names the page…" below drives a call through it; src/components/page/usePageThread.test.tsx ("a thread's own page").

// A page starting a thread without moving the view, as its thread's child: src/stores/bridgeHost.test.ts (thread.new with created-by and focus=false), src/lib/inSidebar.test.ts (a child of a present creator is out of the sidebar).

// The badge's count, the popover's rows (latest first, "2×"), Ask Claude's text and nothing sent:
// src/components/page/PageErrors.test.tsx; which answers count: src/stores/bridgeHost.test.ts.
test("a page's errors show on its strip; Ask Claude's text lands in the thread's prompt; a reload of the page clears them", async ({ page }) => {
  await openBridgeThread(page);
  const badge = card(page).getByTestId("page-errors");
  await doc(page).locator("#misspelt").click();
  await expect(doc(page).locator("#error-out")).toHaveText(/^invalid: .*unknown argument "archivd"/);
  await doc(page).locator("#misspelt").click();
  await doc(page).locator("#missing").click();
  await expect(badge).toHaveText("3");
  await badge.click();
  const pop = page.getByTestId("page-errors-popover");
  await expect(pop).toBeVisible();
  await pop.getByTestId("page-errors-ask").click();
  const prompt = page.getByTestId("thread-composer").getByTestId("composer-prompt");
  await expect(prompt).toHaveAttribute("data-value", /^The page Bridge check \(.*bridge\.html\) got these errors\. Please fix the page:/);
  // A reload of the page clears them.
  const pageRow = page.getByTestId("thread-html-row");
  await pageRow.click();
  await expect(doc(page).locator("body")).toHaveAttribute("data-ready", "1");
  await expect(card(page).getByTestId("page-errors")).toHaveCount(0);
});

test("the panel copy names the page and counts its errors too", async ({ page }) => {
  await openBridgeThread(page);
  await card(page).getByTestId("thread-html-panel").click();
  const inner = page.frameLocator('[data-testid="file-html-frame"]');
  await expect(inner.locator("body")).toHaveAttribute("data-ready", "1");
  await inner.locator("#archive").click();
  const dialog = page.getByTestId("confirm-dialog");
  await expect(dialog.getByTestId("confirm-caller")).toContainText("bridge.html");
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).toHaveCount(0);
  await inner.locator("#invalid").click();
  await expect(page.getByTestId("file-html-footer").getByTestId("page-errors")).toHaveText("1");
});

// Another thread showed the page first, and the card's "Open in a tab" still opens the same
// page: the card's thread, the same storage, nobody else named.
test("the card and the tab opened from it are one page: the card's thread and one storage, whoever showed the page first", async ({ page }) => {
  await openBridgeThread(page);
  await expect(doc(page).locator("#visits")).toHaveText("1");
  const threadName = (await doc(page).locator("#thread").textContent()) ?? "";
  await mockPost(`page?path=${encodeURIComponent(`${CF}/docs/bridge.html`)}&owner=s-1&how=written&at=1`);
  await card(page).getByTestId("thread-html-panel").click();
  const inner = page.frameLocator('[data-testid="file-html-frame"]');
  await expect(inner.locator("body")).toHaveAttribute("data-ready", "1");
  await expect(inner.locator("#thread")).toHaveText(threadName);
  await expect(inner.locator("#visits")).toHaveText("2");
  await expect(page.getByTestId("file-html-footer-owner")).toHaveCount(0);
});

// A page that draws from cf.storage in onChange stays in step in its card and its tab, without a
// reload, both ways.
test("a click in the card shows in the tab, and one in the tab in the card, without a reload", async ({ page }) => {
  await openBridgeThread(page);
  await card(page).getByTestId("thread-html-panel").click();
  const tab = page.frameLocator('[data-testid="file-html-frame"]');
  await expect(tab.locator("body")).toHaveAttribute("data-ready", "1");
  await expect(tab.locator("#visits")).toHaveText("2");
  await tab.locator("#tally").click();
  await tab.locator("#tally").click();
  await expect(tab.locator("#tally-n")).toHaveText("2");
  await expect(doc(page).locator("#tally-n")).toHaveText("2");
  await doc(page).locator("#tally").click();
  await expect(doc(page).locator("#tally-n")).toHaveText("3");
  await expect(tab.locator("#tally-n")).toHaveText("3");
  // Neither reloaded: each still shows the visit it counted when it loaded.
  await expect(doc(page).locator("#visits")).toHaveText("1");
  await expect(tab.locator("#visits")).toHaveText("2");
});

/** The frame's nonce, as the page reads it from its own URL (lib/bridge.ts withNonce). */
const NONCE = () => /[?&]cf-nonce=([^&]+)/.exec(location.search)?.[1] ?? "";

/** A page's plugin commands at the mock, each held until its caller aborts it (mock/bridge.ts). */
const holdCommands = async (): Promise<void> => {
  await fetch(`${mockUrl}/__mock/page-commands/hold?on=true`, { method: "POST" });
};
const mockHeldList = async (): Promise<unknown> => (await fetch(`${mockUrl}/__mock/page-commands`)).json();
const RUN = "plugin.test-watcher.run";

test("a frame led to another grant's page, or to its own without its nonce, has no bridge there", async ({ page }) => {
  await openBridgeThread(page);
  const other = await page.evaluate(`__cfModule("/src/api/files.ts").then((m) => m.previewFile("", "/Users/dev/elsewhere/bridge.html")).then((p) => p.url)`);
  expect(other).toMatch(/^http:\/\/[0-9a-f]{32}\.localhost:\d+\/bridge\.html$/);
  const before = await bridgeCounters(page);
  // Another grant is another host, so the page cannot go there itself (frame.js stops it, as
  // the daemon's pages do): the frame is led there from outside.
  await card(page).locator('[data-testid="thread-html-lightbox-frame"]').evaluate((f: HTMLIFrameElement, url) => {
    f.src = url as string;
  }, other);
  await expect(doc(page).locator("body")).toHaveAttribute("data-ready", "no");
  await expect(doc(page).locator("#thread")).toHaveText(/^unavailable: this page was not opened by Code Foundry in this frame/);
  // The card covers a page that left; its own script can still press its button.
  await expect(card(page).getByTestId("thread-html-lightbox-frame-left")).toBeVisible();
  await doc(page).locator("#notify").dispatchEvent("click");
  await expect(doc(page).locator("#notify-out")).toHaveText(/^unavailable: /);
  // A raw run with no nonce, or a guessed one, is not heard either.
  await doc(page).locator("body").evaluate(() => {
    parent.postMessage({ cf: 1, type: "cf:hello" }, "*");
    parent.postMessage({ cf: 1, type: "cf:invoke", id: "x", name: "notification.post", args: { title: "t", toast: true }, nonce: "0".repeat(32) }, "*");
  });
  await page.waitForTimeout(400);
  expect((await invocations()).some((i) => i.name === "notification.post")).toBe(false);
  // The host sent the new document nothing: no cf:ready, no events of the old one's subscription.
  const after = await bridgeCounters(page);
  await mockPost(`threads?project=repo-cf&count=1&status=idle&prefix=Gone`);
  await page.waitForTimeout(400);
  expect((await bridgeCounters(page)).posts).toBe(after.posts);
  expect(after.subscriptions).toBe(before.subscriptions - 1);
  // The bridge page itself, without its nonce, loaded by the app's document rather than by
  // the page: the same.
  await page.getByTestId("thread-html-close").click();
  await page.getByTestId("thread-html-row").click();
  await expect(doc(page).locator("body")).toHaveAttribute("data-ready", "1");
  await card(page).locator('[data-testid="thread-html-lightbox-frame"]').evaluate((f: HTMLIFrameElement) => {
    f.src = f.src.replace(/[?&]cf-nonce=[^&#]*/, "");
  });
  await expect(doc(page).locator("body")).toHaveAttribute("data-ready", "no");
});

/**
 * The card's frame, which stays the same Frame across its navigations. A navigation the page
 * makes starts after the click or script that asked for it returns (bridge.js carries it on with
 * location.assign), so waiting for the old document's data-ready proves nothing: wait for the
 * frame to commit the new one (its URL), then for that document's data-ready.
 */
async function cardFrame(page: Page): Promise<Frame> {
  const frame = await card(page).locator('[data-testid="thread-html-lightbox-frame"]').elementHandle().then((h) => h.contentFrame());
  if (!frame) throw new Error("the card has no frame");
  return frame;
}

/** Waits until the frame shows `file` (its document committed) and that document's bridge is ready. */
async function navigatedTo(page: Page, frame: Frame, file: RegExp): Promise<void> {
  await expect.poll(() => new URL(frame.url()).pathname).toMatch(file);
  await expect(doc(page).locator("body")).toHaveAttribute("data-ready", "1");
}

test("a page's own other file keeps the bridge and the page's storage, followed by a link or set as its location", async ({ page }) => {
  await openBridgeThread(page);
  await expect(doc(page).locator("#visits")).toHaveText("1");
  const frame = await cardFrame(page);
  const nonce = await doc(page).locator("body").evaluate(NONCE);
  // A link the page adds, followed by the user's click.
  await doc(page).locator("body").evaluate((b) => {
    const a = document.createElement("a");
    a.id = "next";
    a.href = "bridge-next.html#rows";
    a.textContent = "Next";
    b.prepend(a);
  });
  await doc(page).locator("#next").click();
  await navigatedTo(page, frame, /\/bridge-next\.html$/);
  expect(await doc(page).locator("body").evaluate(() => location.pathname)).toMatch(/\/bridge-next\.html$/);
  // The nonce in the query; the fragment is the page's own.
  expect(await doc(page).locator("body").evaluate(() => location.search)).toBe(`?cf-nonce=${nonce}`);
  expect(await doc(page).locator("body").evaluate(() => location.hash)).toBe("#rows");
  // Still the page the frame opened on: its storage, not one of the other file's
  // own.
  await expect(doc(page).locator("#visits")).toHaveText("2");
  await doc(page).locator("#list").click();
  await expect(doc(page).locator("#list-out")).toHaveText(/"threads":\d+/);
  // Back to the first file by script.
  await doc(page).locator("body").evaluate(() => {
    location.href = "bridge.html";
  });
  await navigatedTo(page, frame, /\/bridge\.html$/);
  expect(await doc(page).locator("body").evaluate(() => location.pathname)).toMatch(/\/bridge\.html$/);
  expect(await doc(page).locator("body").evaluate(NONCE)).toBe(nonce);
  await expect(doc(page).locator("#visits")).toHaveText("3");
  await doc(page).locator("#list").click();
  await expect(doc(page).locator("#list-out")).toHaveText(/"threads":\d+/);
});

test("a reload keeps the frame's nonce and its bridge", async ({ page }) => {
  await openBridgeThread(page);
  const nonce = await doc(page).locator("body").evaluate(NONCE);
  expect(nonce).toMatch(/^[0-9a-f]{32}$/);
  await doc(page).locator("body").evaluate(() => {
    location.reload();
  });
  await expect(doc(page).locator("#visits")).toHaveText("2");
  expect(await doc(page).locator("body").evaluate(NONCE)).toBe(nonce);
});

test("an untrusted File tab page is opaque: it cannot reach a thread's page beside it", async ({ page }) => {
  await openBridgeThread(page);
  const target = JSON.stringify({ project: "repo-cf", base: CF, path: "docs/probe.html" });
  await page.evaluate(`__cfModule("/src/stores/filePanel.ts").then((m) => m.openFileInPanel("current", ${target}))`);
  const probe = page.getByTestId("file-html-frame");
  await expect(probe).not.toHaveAttribute("sandbox", /allow-same-origin/);
  await expect(card(page).getByTestId("thread-html-lightbox-frame")).toHaveAttribute("sandbox", /allow-same-origin/);
  // Every sibling (the thread's inline page at least) throws on access.
  await expect(page.frameLocator('[data-testid="file-html-frame"]').locator("body")).toHaveAttribute("data-probe", /^blocked(,blocked)*$/);
});

test("a run id already in flight is refused, and a page's cancel aborts the daemon's command, where a reload does not", async ({ page }) => {
  await openBridgeThread(page);
  // Held, so the commands stay open until the page's cancel ends them.
  await holdCommands();
  // A plugin's command is an act: the user's click in the frame lets the posts below run it.
  await doc(page).locator("#thread").click();
  // Raw posts, as a page could send without the script (it reads its own nonce).
  const results = await doc(page)
    .locator("body")
    .evaluate(async (_body, verb) => {
      const nonce = /[?&]cf-nonce=([^&]+)/.exec(location.search)?.[1] ?? "";
      const got: unknown[] = [];
      addEventListener("message", (e: MessageEvent<{ type?: string; id?: string }>) => {
        if (e.data.type === "cf:result" && e.data.id === "dup") got.push(e.data);
      });
      const run = { cf: 1, type: "cf:run", id: "dup", verb, args: { thread: "s-1" }, nonce };
      parent.postMessage(run, "*");
      parent.postMessage(run, "*");
      await new Promise((r) => setTimeout(r, 500));
      return got;
    }, RUN);
  expect(results).toEqual([{ type: "cf:result", id: "dup", result: { ok: false, code: "invalid", error: "a call with id dup is already running" } }]);
  await expect.poll(mockHeldList).toEqual([{ name: RUN, args: { thread: "s-1" }, aborted: false }]);
  await doc(page)
    .locator("body")
    .evaluate((_body, verb) => {
      const nonce = /[?&]cf-nonce=([^&]+)/.exec(location.search)?.[1] ?? "";
      parent.postMessage({ cf: 1, type: "cf:cancel", id: "dup", nonce }, "*");
      parent.postMessage({ cf: 1, type: "cf:run", id: "next", verb, args: { thread: "s-2" }, nonce }, "*");
    }, RUN);
  await expect.poll(mockHeldList).toEqual([
    { name: RUN, args: { thread: "s-1" }, aborted: true },
    { name: RUN, args: { thread: "s-2" }, aborted: false },
  ]);
  // The page goes, and the act it started goes on: the user hears how it ends.
  await doc(page).locator("body").evaluate(() => {
    location.reload();
  });
  await expect(doc(page).locator("body")).toHaveAttribute("data-ready", "1");
  expect(await mockHeldList()).toEqual([
    { name: RUN, args: { thread: "s-1" }, aborted: true },
    { name: RUN, args: { thread: "s-2" }, aborted: false },
  ]);
});

// Kept: the lightbox frame's own bridge answering (its #thread and a notify round trip) is the
// real iframe's; HtmlFrame.test.tsx has the nonce per frame.
test("the lightbox's copy of a page has its thread's bridge, under a nonce of its own", async ({ page }) => {
  await openBridgeThread(page);
  const cardNonce = await doc(page).locator("body").evaluate(NONCE);
  await page.getByTestId("thread-html-close").click();
  await page.getByTestId("thread-html-row").click();

  const box = page.getByTestId("thread-html-lightbox");
  const inner = box.frameLocator('[data-testid="thread-html-lightbox-frame"]');
  await expect(inner.locator("body")).toHaveAttribute("data-ready", "1");
  await expect(inner.locator("#thread")).not.toHaveText("no thread");
  const boxNonce = await inner.locator("body").evaluate(NONCE);
  expect(boxNonce).toMatch(/^[0-9a-f]{32}$/);
  expect(boxNonce).not.toBe(cardNonce);
  await inner.locator("#notify").click();
  await expect(inner.locator("#notify-out")).toHaveText(/^\{"windows":1\}$/);
});

// Keys in the frame never reach the app; the bridge forwards an Escape the page left alone
// (cf:key with the frame's nonce), and only the lightbox closes on it (page-library-fixes-b).
test("Escape inside the lightbox's page closes the lightbox unless the page consumed it; the card stays", async ({ page }) => {
  await openBridgeThread(page);

  const box = page.getByTestId("thread-html-lightbox");
  const inner = box.frameLocator('[data-testid="thread-html-lightbox-frame"]');
  await expect(inner.locator("body")).toHaveAttribute("data-ready", "1");
  // Focus in the page, as after a click into it.
  await inner.locator("#task").click();
  await expect(inner.locator("#task")).toBeFocused();
  // A page overlay that handles Escape prevents its default: the lightbox stays.
  await inner.locator("body").evaluate(() => {
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") e.preventDefault();
      },
      { once: true },
    );
  });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  await expect(box).toBeVisible();
  // Without the nonce, cf:key is not heard. The card has no frame of its own meanwhile: the
  // modal's is the file's one frame (inline-page-shows).
  await inner.locator("body").evaluate(() => {
    parent.postMessage({ type: "cf:key", key: "Escape", cf: 1 }, "*");
  });
  await page.waitForTimeout(300);
  await expect(box).toBeVisible();
  // Escape nothing consumed closes the lightbox, and only it.
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(page.getByTestId("thread-html-row")).toBeVisible();
});

const mockFetchList = async (): Promise<{ url: string; method: string; headers: Record<string, string>; aborted: boolean }[]> =>
  (await fetch(`${mockUrl}/__mock/fetches`)).json() as Promise<{ url: string; method: string; headers: Record<string, string>; aborted: boolean }[]>;

// cf.fetch's answers (any status a response, errors by host, the strip's count of a refusal):
// src/stores/bridgeHost.test.ts and src/lib/cfBridgeScript.test.ts; the loopback refusal is the
// daemon's (internal/proxyfetch/proxyfetch_test.go). Here the page's timeout reaching the daemon.
test("cf.fetch: a page's timeout aborts the daemon's request", async ({ page }) => {
  await openBridgeThread(page);
  // A page's timeout gives up (cf:cancel, 5 s past its own), which aborts the daemon's request.
  const code = await doc(page)
    .locator("body")
    .evaluate(() =>
      (window as unknown as { cf: { fetch: (u: string, i: object) => Promise<{ ok: boolean; code?: string }> } }).cf.fetch("https://upstream.test/slow", { timeout: 200 }).then(
        (r) => r.code ?? "ok",
      ),
    );
  expect(code).toBe("timeout");
  await expect.poll(async () => (await mockFetchList()).find((f) => f.url.endsWith("/slow"))?.aborted).toBe(true);
});
