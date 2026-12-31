import { expect, test, type Locator, type Page } from "@playwright/test";
import { appPath, invocations, mockPost, mockUrl, openStreams, resetMock, threadsOpenAsTabs } from "./fixtures";

/**
 * The Needs-you inbox, what only a browser shows: the pointer moving from a row into its hover
 * card, the command preview and dialog geometry, the one-line strip in a short pane, and the
 * popup holding one WatchThread (shared with a pane) only while open. What the card shows and
 * which verb each control runs are vitest's (components/needs/*.test.tsx,
 * lib/needsAsk.test.ts).
 */

type Tab = Record<string, unknown> & { id: string };
type Node = { t: "pane"; id: string; tabs: Tab[]; active: string };

const threadTab = (id: string): Tab => ({ id: `t-${id}`, kind: "thread", thread: id });
const pane = (id: string, tabs: Tab[], active = tabs[0]?.id ?? ""): Node => ({ t: "pane", id, tabs, active });

/** One space, "Main", with that tree. */
async function seed(root: Node | null, focus: string): Promise<void> {
  const state = { v: 1, spaces: [{ id: "sp-main", name: "Main", root, focus, mru: [], drafts: [] }], current_space: "sp-main", default_space: "sp-main", threads: {} };
  const res = await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) });
  expect(res.ok).toBe(true);
}

async function openShell(page: Page, height = 900): Promise<void> {
  await page.setViewportSize({ width: 1400, height });
  await page.goto(`${appPath}&shell=1`);
  await expect(page.getByTestId("shell-grid")).toBeVisible();
  await expect(page.locator("[data-shell-list]")).toBeVisible();
}

const rowEl = (page: Page, id: string) => page.locator(`[data-row-key="s:${id}"]`);
const card = (page: Page) => page.getByTestId("needs-card");
const watches = async () => (await openStreams())["ThreadService/WatchThread"] ?? 0;

async function centre(l: Locator): Promise<{ x: number; y: number }> {
  const b = await l.boundingBox();
  if (!b) throw new Error("no box");
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Wait out finite animations (a card's fade); a spinner runs for ever. */
async function still(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

test.beforeEach(async () => {
  await resetMock();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
  await mockPost("needs-you");
});

test("the pointer goes from a row into its card, from the title or from the ask's slot, and acts there", async ({ page }) => {
  await seed(pane("p-1", [threadTab("s-1")]), "p-1");
  await openShell(page);
  const row = rowEl(page, "s-ny-notes");
  // From the title, across the gap into the card.
  const title = row.getByTestId("thread-name");
  await title.hover();
  await expect(card(page)).toBeVisible();
  const go = card(page).getByTestId("needs-card-go");
  const to = await centre(go);
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await expect(card(page)).toBeVisible();
  await expect(go).toBeVisible();
  // Away, then from line 1's right end (where the other rows' hover controls sit: the ask's kind).
  await page.mouse.move(900, 700);
  await expect(card(page)).toHaveCount(0);
  await row.getByTestId("row-ask").hover();
  await expect(card(page)).toBeVisible();
  const deny = card(page).getByTestId("needs-card-deny");
  const at = await centre(deny);
  await page.mouse.move(at.x, at.y, { steps: 12 });
  await expect(card(page)).toBeVisible();
  // Allow, from the card: the thread leaves Needs you and the window stays where it was.
  await card(page).getByTestId("needs-card-allow").click();
  await expect.poll(async () => (await invocations()).filter((i) => i.name === "thread.respond").map((i) => i.args)).toEqual([{ thread: "s-ny-notes", request: "req-ask-s-ny-notes", decision: "allow" }]);
  await expect(rowEl(page, "s-ny-notes")).not.toHaveAttribute("data-section", "needs");
  await expect(page.locator('[data-pane-id="p-1"] [data-testid="shell-tab"][data-active="true"]')).toHaveAttribute("data-tab-id", "t-s-1");
});

test("a long command is previewed in the available room and reviewed in full in a scrolling dialog", async ({ page }) => {
  await seed(null, "");
  await openShell(page, 340);
  await rowEl(page, "s-ny-badge").getByTestId("thread-name").hover();
  await expect(card(page).getByTestId("needs-card-target")).toHaveAttribute("data-kind", "command");
  await still(page);
  const box = await card(page).boundingBox();
  expect(box && box.y + box.height).toBeLessThanOrEqual(340);
  await card(page).getByTestId("needs-card-open").click();
  const popup = page.getByTestId("needs-popup");
  await expect(popup.getByTestId("thread-permission")).toBeVisible();
  await still(page);
  const body = popup.locator(".request-scroll");
  await expect(body).toContainText("/tmp/pr-heads.json");
  const before = await centre(popup.getByTestId("thread-permission-allow"));
  await page.keyboard.press("PageDown");
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await centre(popup.getByTestId("thread-permission-allow"))).toEqual(before);
});

test("a short pane shows the ask as one line above the composer, and the full card again with room", async ({ page }) => {
  await seed(pane("p-1", [threadTab("s-ny-badge")]), "p-1");
  await openShell(page);
  const p1 = page.locator('[data-pane-id="p-1"]');
  await expect(p1.getByTestId("thread-permission")).toBeVisible();
  await expect(p1.getByTestId("ask-strip")).toHaveCount(0);
  await page.setViewportSize({ width: 1400, height: 520 });
  await expect(p1.getByTestId("ask-strip")).toBeVisible();
  await expect(p1.getByTestId("thread-prompts")).toHaveCount(0);
  // Its card on hover, the popup on a click.
  await p1.getByTestId("ask-strip").hover();
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toHaveAttribute("data-anchor", "strip:p-1");
  await p1.getByTestId("ask-strip").click();
  await expect(page.getByTestId("needs-popup")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("needs-popup")).toHaveCount(0);
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect(p1.getByTestId("thread-permission")).toBeVisible();
  await expect(p1.getByTestId("ask-strip")).toHaveCount(0);
});

test("the popup holds one WatchThread while open, shared with a pane showing the same thread", async ({ page }) => {
  await seed(pane("p-1", [threadTab("s-ny-badge")]), "p-1");
  await openShell(page);
  await expect.poll(watches).toBe(1);
  // Another thread's popup: a second stream, gone on close.
  await rowEl(page, "s-ny-port").getByTestId("thread-name").click();
  await expect(page.getByTestId("needs-popup")).toBeVisible();
  await expect(page.getByTestId("needs-popup").getByTestId("thread-question")).toBeVisible();
  await expect.poll(watches).toBe(2);
  await page.getByTestId("needs-popup-not-now").click();
  await expect(page.getByTestId("needs-popup")).toHaveCount(0);
  await expect.poll(watches).toBe(1);
  // The pane's own thread: the popup shares its stream.
  await rowEl(page, "s-ny-badge").getByTestId("thread-name").click();
  await expect(page.getByTestId("needs-popup").getByTestId("thread-permission")).toBeVisible();
  await expect.poll(watches).toBe(1);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("needs-popup")).toHaveCount(0);
  await expect.poll(watches).toBe(1);
});

test("in a 550x360 window (1100x720 at 200%) the card stays in the window and the popup's buttons are never covered", async ({ page }) => {
  await seed(pane("p-1", [threadTab("s-1")]), "p-1");
  await openShell(page);
  // A 1100x720 window at 200% zoom: 550x360 CSS px.
  await page.setViewportSize({ width: 550, height: 360 });
  await rowEl(page, "s-ny-badge").getByTestId("thread-name").hover();
  await expect(card(page)).toBeVisible();
  await still(page);
  // The room right of the sidebar is under the card's 320px minimum: it takes that room, not more.
  const box = await card(page).boundingBox();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(550);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(360);
  // The popup: its thread's ask is taller than its body; the request scrolls, its buttons stay on top of it.
  await rowEl(page, "s-ny-badge").getByTestId("thread-name").click();
  await expect(page.getByTestId("needs-popup").getByTestId("thread-permission")).toBeVisible();
  await still(page);
  for (const id of ["needs-popup-not-now", "needs-popup-go"]) {
    const on = await page.getByTestId(id).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return at !== null && el.contains(at);
    });
    expect(on, `${id} is under the pointer where it is drawn`).toBe(true);
  }
});

const MULTI = "s-ny-multi";
const req = (n: number) => `req-ask-${MULTI}${n === 1 ? "" : `-${String(n)}`}`;
const lines = (page: Page) => rowEl(page, MULTI).getByTestId("needs-line");

/** Where an element's text starts, not its box: a text button's tint reaches past its words. */
const textLeft = (l: Locator) =>
  l.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return r.getBoundingClientRect().left;
  });

test("a text button at the start of a row lines up with the text above it, and the count leaves the popup's line as tall", async ({ page }) => {
  await seed(pane("p-1", [threadTab("s-1")]), "p-1");
  await openShell(page);
  const row = rowEl(page, "s-ny-badge").getByTestId("thread-name");
  await row.hover();
  await expect(card(page)).toBeVisible();
  await still(page);
  const cardText = await card(page).locator(".pend").evaluate((el) => {
    const s = getComputedStyle(el);
    return el.getBoundingClientRect().left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft);
  });
  expect(await textLeft(card(page).getByTestId("needs-card-go"))).toBeCloseTo(cardText, 0);
  await row.click();
  const popup = page.getByTestId("needs-popup");
  await expect(popup.getByTestId("thread-permission")).toBeVisible();
  await still(page);
  const thread = popup.getByTestId("needs-popup-thread");
  expect(await textLeft(popup.getByTestId("needs-popup-go"))).toBeCloseTo(await textLeft(thread), 0);
  const one = (await thread.boundingBox())?.height;
  await popup.getByTestId("needs-popup-not-now").click();
  await expect(popup).toHaveCount(0);
  await lines(page).nth(0).click();
  await expect(popup.getByTestId("needs-stepper-count")).toHaveText("1 of 3");
  await still(page);
  const several = await popup.getByTestId("needs-stepper").evaluate((el) => el.parentElement?.getBoundingClientRect().height);
  expect(several).toBe(one);
});


test("a thread with three requests: its row grows by its lines in the list, and the pointer goes from a line into that request's card", async ({ page }) => {
  await seed(pane("p-1", [threadTab("s-1")]), "p-1");
  await openShell(page);
  await expect(lines(page)).toHaveCount(3);
  // The taller row is measured: it holds its lines, and the next row starts below it.
  const row = await rowEl(page, MULTI).boundingBox();
  const last = await lines(page).nth(2).boundingBox();
  const next = await page.locator('[data-row-key="h:active"]').boundingBox();
  if (!row || !last || !next) throw new Error("no box");
  expect(last.y + last.height).toBeLessThanOrEqual(row.y + row.height);
  expect(next.y).toBeGreaterThanOrEqual(row.y + row.height);
  // The second line's card, not the row's: its command, reached across the gap.
  await lines(page).nth(1).hover();
  await expect(card(page)).toHaveCount(1);
  await expect(card(page)).toHaveAttribute("data-request-id", req(2));
  await expect(card(page).getByTestId("needs-card-target")).toContainText("gh pr edit 482");
  const allow = card(page).getByTestId("needs-card-allow");
  const to = await centre(allow);
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await expect(card(page)).toHaveCount(1);
  await expect(card(page)).toHaveAttribute("data-request-id", req(2));
  // Back on the title: the row's card, on its oldest request, once the line's has gone.
  await rowEl(page, MULTI).getByTestId("thread-name").hover();
  await expect(page.locator(`[data-testid="needs-card"][data-anchor="sidebar:${MULTI}"]`)).toBeVisible();
  await expect(page.locator('[data-testid="needs-card"][data-request-id]')).toHaveCount(0);
  await lines(page).nth(1).hover();
  await expect(page.locator(`[data-testid="needs-card"][data-anchor="sidebar:${MULTI}"]`)).toHaveCount(0);
  await expect(card(page)).toHaveAttribute("data-request-id", req(2));
  await card(page).getByTestId("needs-card-allow").click();
  await expect.poll(async () => (await invocations()).filter((i) => i.name === "thread.respond").map((i) => i.args)).toEqual([{ thread: MULTI, request: req(2), decision: "allow" }]);
  await expect(lines(page)).toHaveCount(2);
  // The press stayed in the card: no thread opened behind it.
  await expect(page.locator('[data-pane-id="p-1"] [data-testid="shell-tab"][data-active="true"]')).toHaveAttribute("data-tab-id", "t-s-1");
});

test("the popup's stepper: the arrow keys reach it from the ask, and an answer by key moves to the next request", async ({ page }) => {
  await seed(pane("p-1", [threadTab("s-1")]), "p-1");
  await openShell(page);
  await lines(page).nth(2).click();
  const popup = page.getByTestId("needs-popup");
  await expect(popup).toHaveAttribute("data-request-id", req(3));
  await expect(popup.getByTestId("thread-question")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(popup).toHaveAttribute("data-request-id", req(2));
  await expect(popup.getByTestId("thread-permission")).toBeFocused();
  await expect(popup.getByTestId("thread-prompts").locator(".pend")).toHaveCount(1);
  // In the deny reason the arrows move the caret.
  await page.keyboard.press("3");
  await expect(popup.getByTestId("thread-deny-reason")).toBeFocused();
  await page.keyboard.type("no");
  await page.keyboard.press("ArrowLeft");
  await expect(popup.getByTestId("thread-deny-reason")).toBeFocused();
  await expect(popup).toHaveAttribute("data-request-id", req(2));
  await page.keyboard.press("Escape");
  await expect(popup).toBeVisible();
  // Allowed by its digit: the next one after it, the question.
  await popup.getByTestId("thread-permission").focus();
  await page.keyboard.press("1");
  await expect(popup).toHaveAttribute("data-request-id", req(3));
  await expect(popup.getByTestId("thread-question")).toBeFocused();
  await expect.poll(async () => (await invocations()).filter((i) => i.name === "thread.respond").map((i) => i.args)).toEqual([{ thread: MULTI, request: req(2), decision: "allow" }]);
});

test("holding a decision key across focus changes answers once, then a fresh press works", async ({ page }) => {
  await seed(pane("p-1", [threadTab("s-1")]), "p-1");
  await openShell(page);
  await lines(page).first().click();
  const popup = page.getByTestId("needs-popup");
  const permission = popup.getByTestId("thread-permission");
  await expect(permission).toBeFocused();
  await page.keyboard.down("1");
  await expect(permission).toHaveAttribute("data-request-id", req(2));
  await expect(permission).toBeFocused();
  await page.keyboard.down("1");
  await page.keyboard.up("1");
  await page.keyboard.press("3");
  await expect(popup.getByTestId("thread-deny-reason")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("1");
  await expect(popup.getByTestId("thread-question")).toBeFocused();
  expect((await invocations()).filter((i) => i.name === "thread.respond").map((i) => i.args.request)).toEqual([req(1), req(2)]);
});

test("in a short pane a longer request scrolls without hiding or moving the dots", async ({ page }) => {
  await seed(pane("p-1", [threadTab(MULTI)]), "p-1");
  await openShell(page, 665);
  const paneDock = page.getByTestId("thread-pane");
  const dot = paneDock.getByTestId("needs-stepper-dot").nth(2);
  await expect(dot).toBeVisible();
  await still(page);
  const position = await centre(dot);
  await dot.click();
  await expect(paneDock.getByTestId("thread-question")).toBeFocused();
  await still(page);
  expect(await centre(dot)).toEqual(position);
  await expect(paneDock.getByRole("button", { name: "Show more", exact: true })).toBeVisible();
  await expect(paneDock.getByTestId("ask-strip")).toHaveCount(0);
});

test("the dots and the popup's buttons stay put as a longer request grows upwards", async ({ page }) => {
  await seed(pane("p-1", [threadTab(MULTI)]), "p-1");
  await openShell(page);
  const paneDock = page.getByTestId("thread-pane");
  // The dots arrive with the pending list. Shift+Tab needs the card from the thread log.
  await expect(paneDock.getByTestId("thread-permission")).toBeVisible();
  const dots = paneDock.getByTestId("needs-stepper-dot");
  const at = await centre(dots.nth(2));
  await paneDock.getByTestId("thread-composer").locator('[contenteditable="true"]').click();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(paneDock.getByTestId("thread-question")).toBeFocused();
  expect(await centre(dots.nth(2))).toEqual(at);
  await lines(page).nth(0).click();
  const popup = page.getByTestId("needs-popup");
  await expect(popup.getByTestId("thread-permission")).toBeFocused();
  await still(page);
  const initial = await centre(popup);
  expect(Math.abs(initial.y - 450)).toBeLessThan(1);
  const first = await popup.boundingBox();
  // The buttons stay where the first request put them: a taller request grows the popup upwards.
  // Go to thread, alone at the start, keeps its place across the row; the others follow the request's own.
  const go = popup.getByTestId("needs-popup-go");
  const position = await centre(go);
  await expect(popup.getByTestId("needs-stepper-count")).toHaveText("1 of 3");
  await popup.getByTestId("needs-stepper-next").click();
  await popup.getByTestId("needs-stepper-next").click();
  await expect(popup.getByTestId("thread-question")).toBeFocused();
  await expect(popup.getByTestId("needs-stepper-count")).toHaveText("3 of 3");
  const taller = await popup.boundingBox();
  expect(taller?.y).toBeLessThan(first?.y ?? 0);
  expect(await centre(go)).toEqual(position);
  await page.keyboard.press("3");
  const custom = popup.getByLabel("Other answer");
  await expect(custom).toBeFocused();
  await page.keyboard.type("release/123");
  await page.keyboard.press("Escape");
  await expect(popup.getByTestId("thread-question")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect(paneDock.getByLabel("Other answer")).toHaveValue("release/123");
});

test("the quick dialog returns keyboard focus to an unfinished message after the last answer", async ({ page }) => {
  await seed(pane("p-1", [threadTab("s-1")]), "p-1");
  await openShell(page);
  const editor = page.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await editor.click();
  await page.keyboard.type("Keep this draft");
  await page.keyboard.press("Meta+Shift+n");
  const popup = page.getByTestId("needs-popup");
  await expect(popup.getByTestId("thread-permission")).toBeFocused();
  await page.keyboard.press("1");
  await expect(popup).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText("Keep this draft");
});

test("hover denial opens the selected request and backs out to that request without sending", async ({ page }) => {
  await seed(pane("p-1", [threadTab(MULTI)]), "p-1");
  await openShell(page);
  await lines(page).nth(1).hover();
  await card(page).getByTestId("needs-card-deny").click();
  const popup = page.getByTestId("needs-popup");
  const reason = popup.getByTestId("thread-deny-reason");
  await expect(reason).toBeFocused();
  await reason.fill("Only after tests");
  await page.keyboard.press("Escape");
  await expect(popup.getByTestId("thread-permission")).toBeFocused();
  await popup.getByTestId("needs-popup-go").click();
  await expect(popup).toHaveCount(0);
  const dock = page.getByTestId("thread-pane");
  await expect(dock.getByTestId("thread-permission")).toHaveAttribute("data-request-id", req(2));
  await dock.getByTestId("thread-permission-deny").click();
  await expect(dock.getByTestId("thread-deny-reason")).toHaveValue("Only after tests");
  expect((await invocations()).filter((i) => i.name === "thread.respond")).toEqual([]);
});
