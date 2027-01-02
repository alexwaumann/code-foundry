import { expect, test, type Locator, type Page } from "@playwright/test";
import { dragSelect, mockPost, openApp, openStreams, resetMock } from "./fixtures";
import { openFromMore } from "./emberMore";

/**
 * Ember in the GUI over the mock's Ember (mock/ember.ts, its chat mock/emberChat.ts): the pinned row above New thread
 * while ember.enabled is on, the chat with its turns (drawn as a thread's) and task links, the Board panel, and the
 * worker-model chips. Ember is off after a reset; POST /__mock/ember?enabled=true turns it on. The board's "Validate
 * notes API input" task is a lead (s-ember-lead, waiting on its team) with three workers below it.
 */

const emberRow = (page: Page) => page.getByTestId("sidebar-ember");
const pane = (page: Page) => page.getByTestId("ember-pane");
const board = (page: Page) => page.getByTestId("ember-board");
/** Ember's replies: the thread's text rows, final (a text folded into a run is not). */
const replies = (page: Page) => pane(page).locator('[data-testid="thread-text"][data-final]');

async function enable(): Promise<void> {
  await mockPost("ember?enabled=true");
}

async function openChat(page: Page): Promise<void> {
  await emberRow(page).click();
  await expect(pane(page)).toBeVisible();
  await expect(replies(page).first()).toBeVisible();
}

test.beforeEach(async () => {
  await resetMock();
});

// The row showing only while Ember is on, its status, task, thread count and flame:
// src/ember/components/EmberRow.test.tsx; the thread list never listing Ember: src/components/sidebar/Sidebar.test.tsx.
test("the row sits 8px under the menu pane, above the first thread row", async ({ page }) => {
  await enable();
  await openApp(page);
  await expect(emberRow(page)).toBeVisible();
  const rowBox = await emberRow(page).boundingBox();
  const menuBox = await page.getByTestId("sidebar-menu").boundingBox();
  const firstBox = await page.locator('[data-testid="sidebar-main"] [role="option"]').first().boundingBox();
  expect(rowBox && menuBox && rowBox.y - (menuBox.y + menuBox.height)).toBe(8);
  expect(rowBox && firstBox && rowBox.y + rowBox.height <= firstBox.y).toBe(true);
});

/** The lengths of the flame's two outlines, as the browser draws them. */
const outline = (flame: Locator) => flame.evaluate((el) =>
  Array.from(el.querySelectorAll<SVGPathElement>('[data-part="fire"], [data-part="core"]'), (path) => path.getTotalLength()));
/** One term of what an SVG part's own transform comes to. */
const matrix = (part: Locator, term: "b" | "e") =>
  part.evaluate((el, name) => (el as SVGGElement).transform.baseVal.consolidate()?.matrix[name] ?? 0, term);

// Sample the actual curves. A CSS transform on the whole icon leaves their lengths unchanged.
test("Ember's flame changes shape in WebKit even with Reduce Motion on", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await enable();
  await openApp(page);
  const flame = emberRow(page).getByTestId("ember-flame");
  await expect(flame).toHaveAttribute("data-state", "working");
  const lengths = () => outline(flame);
  const initial = await lengths();
  await expect.poll(lengths).not.toEqual(initial);
});

test("the flame tracks a nearby pointer, leans into strokes and still opens the chat on click", async ({ page }) => {
  await enable();
  await openApp(page);
  const row = emberRow(page).getByTestId("ember-flame");
  await row.click();
  const flame = pane(page).getByTestId("ember-title").getByTestId("ember-flame");
  const box = await flame.boundingBox();
  if (!box) throw new Error("missing header flame");
  const move = (x: number) => page.mouse.move(box.x + x * box.width, box.y + box.height / 2);
  const direction = () => matrix(flame.locator(".gaze"), "e");
  await move(-.5);
  await expect.poll(direction).toBeLessThan(-1);
  await move(1.5);
  await expect.poll(direction).toBeGreaterThan(1);
  await move(.15);
  await move(.85);
  await move(.15);
  const heart = flame.locator('[data-shape="heart"]');
  await expect(heart).toHaveCount(1);
  await expect.poll(() => matrix(flame.locator(".sprite"), "b")).toBeLessThan(-.05);
  // Holding still yields the prompt again without another pointer event.
  await expect(heart).toHaveCount(0);
  await expect(flame.locator(".command")).toHaveAttribute("opacity", "1");
});

test("the first message takes Ember from the composer to the header, where the last task gets one celebration", async ({ page }) => {
  await mockPost("ember?enabled=true&empty=true");
  await openApp(page);
  await emberRow(page).click();
  const intro = pane(page).getByTestId("ember-empty");
  const header = pane(page).getByTestId("ember-title").getByTestId("ember-flame");
  const composer = pane(page).getByTestId("thread-composer");
  await expect(intro).toBeVisible();
  await expect(header).toHaveCount(0);
  const start = await intro.boundingBox();
  const dock = await composer.boundingBox();
  expect(start && dock && Math.abs(start.y + start.height - dock.y) < 1).toBe(true);
  await composer.getByTestId("composer-input").click();
  await page.keyboard.type("Draft the release notes.");
  await page.keyboard.press("Enter");
  await expect(intro).toHaveCount(0);
  await expect(header).toBeVisible();
  await expect(emberRow(page).getByTestId("ember-flame")).toHaveCount(0);
  await expect(header).toHaveAttribute("data-state", "idle", { timeout: 10_000 });
  await expect(pane(page).getByTestId("thread-user")).toContainText("Draft the release notes.");

  // The mock runs the real board verbs and delivers the resulting snapshots over WatchBoard.
  const task = (verb: string, args: Record<string, string>) =>
    page.evaluate<{ resultJson: string }>(`__cfModule("/src/stores/commands.ts").then(m => m.runCommandForResult("ember.task.${verb}", ${JSON.stringify(args)}, {quiet:true}))`);
  const added = await task("add", { title: "Release notes", state: "doing" });
  const { id } = JSON.parse(added.resultJson) as { id: string };
  await expect(pane(page).getByTestId("ember-header-status")).not.toHaveText("Nothing in progress");
  await task("done", { id, outcome: "Published" });
  await expect(header).toHaveAttribute("data-celebration", /^(burst|twirl|heart)$/);
  await expect(page.locator("[data-celebration]")).toHaveCount(1);
  await expect(page.locator("[data-celebration]")).toHaveCount(0);
});

test("turning Ember off closes its eyes and lets it settle before the Zs appear, then it wakes", async ({ page }) => {
  await enable();
  await openApp(page);
  await page.keyboard.press("Meta+,");
  await page.getByTestId("settings-nav-ember").click();
  const row = page.locator('[data-setting="ember.enabled"]');
  const toggle = row.getByRole("switch");
  const flame = row.getByTestId("ember-flame");
  const z = row.locator(".doze path").last();
  const body = flame.locator(".sprite");
  await expect(z).toHaveAttribute("opacity", "0");
  await toggle.click();
  await expect(flame).toHaveAttribute("data-asleep", "true");
  await expect(z).toBeVisible();
  await expect(z).toHaveAttribute("opacity", "1");
  await expect(body).toHaveAttribute("opacity", "0.72");
  await toggle.click();
  await expect(z).toHaveAttribute("opacity", "0");
  await expect(body).toHaveAttribute("opacity", "1");
  const awake = await outline(flame);
  await expect.poll(() => outline(flame)).not.toEqual(awake);
});

// The row opening the chat (selected), the chat's header and prompt, and the row's menu: src/ember/components/EmberRow.test.tsx ("a click opens the chat…", "its menu: Open board and Settings only…") and EmberPane.test.tsx ("the flame and Ember, the board's summary…").

// The arrows reaching the row from the thread list (Home, Enter, ↓ and ↑ back): src/components/sidebar/Sidebar.test.tsx ("Ember's row").

test("Activity opens above the same journal position at the end, middle and beginning, without extra watches", async ({ page }) => {
  await enable();
  await openApp(page);
  await openChat(page);
  const chat = pane(page);
  const more = chat.getByTestId("ember-more");
  const timeline = chat.getByTestId("thread-timeline");
  const editor = chat.getByTestId("thread-composer").locator('[contenteditable="true"]');
  await editor.fill("Keep this draft");
  const position = () => timeline.evaluate((el) => [el.scrollTop, el.scrollHeight, ...Array.from(el.querySelectorAll("[data-index]"), (r) => r.getBoundingClientRect().top)]);
  for (const tick of [-1, 1, 0]) {
    if (tick >= 0) {
      const bookmark = chat.getByTestId("prompt-rail-tick").nth(tick);
      await bookmark.click();
      await expect(bookmark).toHaveAttribute("data-current", "true");
    }
    await editor.focus();
    const before = await position();
    await openFromMore(chat, "Activity");
    const activity = page.getByRole("dialog", { name: "Activity" });
    await expect(activity).toBeInViewport({ ratio: 1 });
    await activity.getByRole("button", { name: /started 2 workers/ }).click();
    await activity.getByTestId("thread-tool").first().click();
    expect(await position()).toEqual(before);
    const streams = await openStreams();
    expect(streams["ThreadService/WatchThread"]).toBe(1);
    expect(streams["EmberService/WatchBoard"]).toBe(1);
    await page.keyboard.press("Escape");
    await expect(activity).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(editor).toHaveText("Keep this draft");
    expect(await position()).toEqual(before);
  }
  // By keyboard: the menu's button, Activity its third item; the keyboard comes back to the button.
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Requests" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Activity" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
});

test("Find and citations reveal earlier prose between tools in place", async ({ page }) => {
  await enable();
  await openApp(page);
  await openChat(page);
  const chips = page.getByTestId("thread-composer").locator('[data-testid="prompt-tag"][data-tag-kind="cite"]');
  const last = replies(page).last();
  await expect(last).toContainText("the worker is still drafting");
  await dragSelect(page, last, "the worker is still drafting");
  await page.getByTestId("cite-with-note").click();
  await expect(page.getByTestId("cite-comment")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(chips).toHaveText(["the worker is still…"]);
  await page.keyboard.press("Meta+f");
  const input = page.getByTestId("thread-find-input");
  await input.fill("both can start now");
  const note = pane(page).getByTestId("thread-text").filter({ hasText: "both can start now" });
  await expect(note).toBeInViewport({ ratio: 1 });
  await input.press("Escape");
  await dragSelect(page, note, "both can start now");
  await page.getByTestId("cite-button").click();
  await expect(chips).toHaveCount(2);
  await jumpShown(page).click();
  await expect(note).not.toBeInViewport();
  await chips.nth(1).click();
  await expect(page.getByTestId("cite-popover")).toBeVisible();
  await expect(note).toBeInViewport({ ratio: 1 });
});

// The dock: the row sitting above the composer with the chat's bridge, no agents strip, Working while Ember works
// and never a snooze segment, the bridge told the live turn's message: src/ember/components/EmberPane.test.tsx and
// EmberTimeline.test.tsx; the segments' rules: ComposerRow.test.tsx. What is left is the live list.

/** Ember live (`live=true`: a running turn with a queued message), its chat open. */
async function openLive(page: Page): Promise<void> {
  await mockPost("ember?enabled=true&live=true");
  await openApp(page);
  await emberRow(page).click();
  await expect(pane(page)).toBeVisible();
  await expect(pane(page).getByTestId("thread-queued")).toBeInViewport();
}

/**
 * Wheels the chat up by `px`, so the list stops following its bottom. Once the list has stopped
 * moving: WebKit drops a wheel that lands just after the list's own scroll to its bottom (the rows
 * measured as the chat opens), and the list then follows its bottom as before.
 */
async function wheelUp(page: Page, px: number): Promise<void> {
  const timeline = pane(page).getByTestId("thread-timeline");
  await expect.poll(() => timeline.evaluate((el) => new Promise<boolean>((still) => {
    let moved = false;
    const scrolled = () => { moved = true; };
    el.addEventListener("scroll", scrolled);
    const height = el.scrollHeight;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.removeEventListener("scroll", scrolled);
      still(!moved && el.scrollHeight === height);
    }));
  }))).toBe(true);
  const box = await timeline.boundingBox();
  if (!box) throw new Error("no timeline");
  await page.mouse.move(box.x + 300, box.y + 200);
  await page.mouse.wheel(0, -px);
}

const jumpShown = (page: Page) => pane(page).locator('[data-testid="thread-jump-bottom"][data-shown]');

test("the live timer keeps the original start, and Jump to bottom returns to the queued message", async ({ page }) => {
  await openLive(page);
  const chat = pane(page);
  const working = chat.getByTestId("pill-working");
  const prompt = chat.locator('.cf-ember-entry[data-speaker="you"]').filter({ hasText: "Does the notes worker" });
  await expect(working).toHaveText(/^Working/);
  const sent = Date.parse(await prompt.locator("time").getAttribute("datetime") ?? "");
  await expect.poll(() => working.evaluate((el, start) => {
    const value = el.textContent;
    const seconds = Number(/(\d+)m/.exec(value)?.[1] ?? "0") * 60 + Number(/(\d+)s/.exec(value)?.[1] ?? "0");
    return Math.abs((Date.now() - start) / 1000 - seconds);
  }, sent)).toBeLessThan(2);
  const queued = chat.getByTestId("thread-queued");
  await expect(jumpShown(page)).toHaveCount(0);
  await wheelUp(page, 900);
  await expect(jumpShown(page)).toBeVisible();
  await expect(working).toBeVisible();
  await expect(queued).not.toBeInViewport();
  await jumpShown(page).click();
  await expect(jumpShown(page)).toHaveCount(0);
  await expect(queued).toBeInViewport();
  await openFromMore(chat, "Activity");
  const activity = page.getByRole("dialog", { name: "Activity" });
  await activity.getByRole("button", { name: /Does the notes worker/ }).click();
  await expect(activity.getByTestId("thread-tool").last()).toBeInViewport();
});

// On a busy Mac the scroll of a wheel lands well after the wheel itself: the list stays where the wheel took it.
test("a wheel up whose scroll lands late still stops the chat following its bottom", async ({ page }) => {
  await openLive(page);
  // The page's clock jumps ahead right after the wheel's own handlers (this one is added after the
  // app's), as a main thread held that long would have it when the wheel's scroll lands.
  await page.evaluate(() => {
    const now = performance.now.bind(performance);
    let ahead = 0;
    performance.now = () => now() + ahead;
    window.addEventListener("wheel", () => {
      ahead = 1000;
    }, { once: true });
  });
  await wheelUp(page, 900);
  await expect(jumpShown(page)).toBeVisible();
  await expect(pane(page).getByTestId("thread-queued")).not.toBeInViewport();
});

test("the prompt rail ticks what the user wrote, not the wakes; a tick brings its prompt to the top", async ({ page }) => {
  await openLive(page);
  const ticks = pane(page).getByRole("navigation", { name: "Prompts" }).getByTestId("prompt-rail-tick");
  await expect(ticks).toHaveCount(5);
  await expect(ticks.nth(0)).toHaveAttribute("aria-label", /^Prompt 1 of 5: TestSendSpawnFailure fails/);
  await expect(ticks.nth(4)).toHaveAttribute("data-current", "true");
  await ticks.nth(0).click();
  await expect(ticks.nth(0)).toHaveAttribute("data-current", "true");
  await expect(pane(page).getByTestId("thread-user").filter({ hasText: "TestSendSpawnFailure fails" })).toBeInViewport();
  await expect(jumpShown(page)).toBeVisible();
});

// A task link's words, its click to the board at its task and its live state: unit-tested in
// src/ember/components/TaskPointer.test.tsx, EmberPane.test.tsx and BoardSurface.test.tsx.

// The board's sections, counts, cards, worker rows, a live new task and a worker row's click:
// src/ember/components/BoardSurface.test.tsx.
test("the sidebar row, the chat and the board panel share one WatchBoard stream", async ({ page }) => {
  await enable();
  await openApp(page);
  await openChat(page);
  await page.getByTestId("ember-board-toggle").click();
  await expect(board(page).getByTestId("ember-board-counts")).toBeVisible();
  expect((await openStreams())["EmberService/WatchBoard"]).toBe(1);
});

// Which rows a card shows, their tree line as data and what Answer opens: src/ember/lib/ember.test.ts and
// src/ember/components/BoardSurface.test.tsx. Here, what only layout shows: the line meets each dot,
// and in a narrow panel a thread's name keeps the room while its report gives way.
test("the board's tree line runs under the dots, and a narrow panel cuts the report before the name", async ({ page }) => {
  await enable();
  await openApp(page);
  await openChat(page);
  await page.getByTestId("ember-board-toggle").click();
  // The board panel at about 310px, beside the chat.
  await page.setViewportSize({ width: 900, height: 900 });
  const lead = board(page).locator('[data-testid="ember-task"][data-task="t-4c5d6e7f"]');
  await expect(lead.getByTestId("ember-worker")).toHaveCount(4);
  const geometry = await lead.evaluate((card) => {
    const mid = (el: Element | null) => (el ? el.getBoundingClientRect().left + el.getBoundingClientRect().width / 2 : NaN);
    // The middle of an elbow's line: its left border.
    const line = (el: Element | null) => (el ? el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).borderLeftWidth) / 2 : NaN);
    const rows = [...card.querySelectorAll('[data-testid="ember-worker"]')];
    return {
      // The level 0 line under the card's icon; level 1 under the lead's dot. The lines sit on
      // whole pixels, so level 0's is half a pixel left of the icon's middle (BoardSurface railX);
      // a working icon spins, and the box of it turned can be off by a few thousandths of a pixel.
      icon: mid(card.querySelector("[data-icon]")),
      lead: mid(rows[0]?.querySelector("[data-dot]") ?? null),
      elbows: rows.map((r) => line(r.querySelector("[data-elbow]"))),
      cut: rows.map((r) => {
        const name = r.querySelector<HTMLElement>('[data-testid="ember-worker-title"]');
        const meta = r.querySelector<HTMLElement>('[data-testid="ember-worker-meta"]');
        return { name: name ? name.scrollWidth > name.clientWidth : false, meta: meta?.clientWidth ?? 0, report: meta?.className.includes("basis-0") ?? false };
      }),
      width: card.getBoundingClientRect().width,
    };
  });
  expect(geometry.width).toBeLessThan(320);
  expect(Math.abs((geometry.elbows[0] ?? 0) - geometry.icon)).toBeLessThanOrEqual(1);
  for (const x of geometry.elbows.slice(1)) expect(Math.abs(x - geometry.lead)).toBeLessThanOrEqual(1);
  // A name is cut only once its report is down to its least (min-w-10).
  for (const row of geometry.cut) if (row.name && row.report) expect(row.meta).toBeLessThanOrEqual(40);
  expect(geometry.cut.some((row) => row.name && row.report)).toBe(true);
});

// The Scheduled list and its ×: unit-tested in src/ember/components/BoardSurface.test.tsx.

// A lead's team on the board, the row and the header: unit-tested in src/ember/components/BoardSurface.test.tsx,
// EmberRow.test.tsx and EmberPane.test.tsx.

// Needs input on the row (amber, the flame) and on the board's worker and card, and back to Working once
// answered: src/ember/components/EmberRow.test.tsx and BoardSurface.test.tsx.
test("a worker waiting on the user: cmd+shift+n goes to Ember first (its row is the first that needs the user)", async ({ page }) => {
  await enable();
  await openApp(page);
  const status = emberRow(page).getByTestId("ember-row-status");
  await mockPost(`thread/status?id=s-ember-team-put&status=attention&reason=${encodeURIComponent("question: 404 or 422 for a bad id?")}`);
  await expect(status).toHaveText("Needs input");
  await page.keyboard.press("Meta+Shift+n");
  await expect(pane(page)).toBeVisible();
  // Opening the chat does not clear it: only an answer does.
  await expect(status).toHaveText("Needs input");
});

// Paths in Ember's chat (an absolute one under a project a chip opening the File tab, relative ones and
// git ranges code): src/ember/components/EmberTimeline.test.tsx.

// The Board listed only in Ember's chat's panel: unit-tested in src/ember/surfaces/ember.test.tsx.

// Settings › Ember (the nav flame, the worker-model chips): unit-tested in src/ember/settings/WorkerModelsEditor.test.tsx.

// ---------- the rows, the header and the settings ----------

// The header's and the row's counts, Needs input and timers: unit-tested in src/ember/components/EmberPane.test.tsx,
// EmberRow.test.tsx and TaskPointer.test.tsx.

// A budget stop on the row and the board: unit-tested in src/ember/components/EmberRow.test.tsx and BoardSurface.test.tsx.

// A task link's board title, glyph, tooltip and branch, and a rename reaching every link: unit-tested in
// src/ember/components/TaskPointer.test.tsx.

// A restart that cut Ember's turn (the line above the cut turn's gutter, Interrupted on the row, the line staying once
// Ember picks up): src/ember/components/EmberTimeline.test.tsx; finding the cut: src/ember/lib/ember.test.ts (restartCuts).

// The board's ages, a done piece's outcome and branch, Worker for a repeated title and a lead's names: unit-tested in
// src/ember/components/BoardSurface.test.tsx.

// ---------- the board ----------

// An idle worker on a doing task (Worker idle, To check, Blocked) on the row, the header, the link and the board:
// unit-tested in src/ember/components/EmberRow.test.tsx, EmberPane.test.tsx, TaskPointer.test.tsx and BoardSurface.test.tsx.
