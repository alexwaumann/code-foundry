import { expect, test, type Locator, type Page } from "@playwright/test";
import { dragSelect, mockPost, openApp, openStreams, resetMock } from "./fixtures";

/**
 * Ember in the GUI (docs/notes/ember-3-gui.md) over the mock's Ember (mock/ember.ts, its
 * chat mock/emberChat.ts): the pinned row above New thread while ember.enabled is on, the
 * chat with its turns (a thread's, docs/notes/ember-thread-parity.md) and task links, the Board panel, and the worker-model
 * chips. Ember is off after a reset; POST /__mock/ember?enabled=true turns it on. The
 * board's "Validate notes API input" task is a lead (s-ember-lead, waiting on its team)
 * with three workers below it (docs/notes/ember-fixes-1-gui.md).
 */

const emberRow = (page: Page) => page.getByTestId("sidebar-ember");
const pane = (page: Page) => page.getByTestId("ember-pane");
const board = (page: Page) => page.getByTestId("ember-board");
/** Ember's replies: the thread's text rows, final (a text folded into a run is not). */
const replies = (page: Page) => pane(page).locator('[data-testid="thread-text"][data-final]');

async function enable(): Promise<void> {
  await mockPost("ember?enabled=true");
}

/** Wheels the chat up until `target` is inside it (the list stays pinned to its bottom until the user scrolls). */
async function wheelTo(page: Page, target: Locator): Promise<void> {
  const box = await page.getByTestId("thread-timeline").boundingBox();
  if (!box) return;
  await page.mouse.move(box.x + 200, box.y + 200);
  for (let i = 0; i < 40; i++) {
    const t = (await target.count()) > 0 ? await target.boundingBox() : null;
    if (t && t.y >= box.y && t.y + t.height <= box.y + box.height) return;
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(50);
  }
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
// src/components/ember/EmberRow.test.tsx; the thread list never listing Ember: src/components/sidebar/Sidebar.test.tsx.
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

// Sample the actual curves. A CSS transform on the whole icon leaves their lengths unchanged.
test("Ember's flame changes shape in WebKit even with Reduce Motion on", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await enable();
  await openApp(page);
  const flame = emberRow(page).getByTestId("ember-flame");
  await expect(flame).toHaveAttribute("data-state", "working");
  const lengths = () => flame.evaluate((el) => Array.from(el.querySelectorAll("path"), (path) => path.getTotalLength()));
  const initial = await lengths();
  await expect.poll(lengths).not.toEqual(initial);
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
  await expect(emberRow(page).getByTestId("ember-flame")).toHaveAttribute("data-still", "true");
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
  await expect(z).toHaveCSS("opacity", "0");
  await toggle.click();
  await expect(flame).toHaveAttribute("data-asleep", "true");
  await expect(flame.locator("animate")).toHaveCount(0);
  await expect(z).toHaveCSS("opacity", "1");
  await expect(flame).toHaveCSS("opacity", "0.72");
  await toggle.click();
  await expect(z).toHaveCSS("opacity", "0");
  await expect(flame).toHaveCSS("opacity", "1");
  await expect(flame.locator("animate")).toHaveCount(2);
});

// The row opening the chat (selected), the chat's header and prompt, and the row's menu: src/components/ember/EmberRow.test.tsx ("a click opens the chat…", "its menu: Open board and Settings only…") and EmberPane.test.tsx ("the flame and Ember, the board's summary…").

// The arrows reaching the row from the thread list (Home, Enter, ↓ and ↑ back): src/components/sidebar/Sidebar.test.tsx ("Ember's row").

// What each turn did in Ember's words: src/lib/ember.test.ts (workSummary); the turns as a thread's (wakes without
// notes, the header's summary, the gutter without Fork, the restart line): src/lib/ember.test.ts (buildEmberRows) and
// src/components/ember/EmberTimeline.test.tsx; Show work's store choice: src/components/ember/EmberPane.test.tsx.
// What is left is the virtualized chat.
test("turns fold as a thread's; one opens in place after a wheel up; Show work mounts every turn open", async ({ page }) => {
  await enable();
  await openApp(page);
  await openChat(page);
  const heads = pane(page).getByTestId("thread-turn-header");
  const turn = heads.filter({ hasText: "started 2 workers" });
  await wheelTo(page, turn);
  await turn.getByRole("button").click();
  await expect(turn.getByRole("button")).toHaveAttribute("aria-expanded", "true");
  await expect(pane(page).getByTestId("thread-wake-note")).toHaveCount(0);
  await expect(heads.filter({ hasText: "wake from Bump wails" }).getByRole("button")).toHaveAttribute("aria-expanded", "false");
  await page.getByTestId("ember-show-work").click();
  await expect(page.getByTestId("ember-show-work")).toHaveAttribute("aria-pressed", "true");
  // Every header on screen (the open turns push the rest out of the virtualized list).
  const open = () => heads.locator("button").evaluateAll((els) => els.map((e) => e.getAttribute("aria-expanded") === "true"));
  await expect.poll(async () => (await open()).every(Boolean)).toBe(true);
  await page.getByTestId("ember-show-work").click();
  await expect.poll(async () => (await open()).some(Boolean)).toBe(false);
});

// Only a turn's reply showing in its fold (Copy reply in the gutter, its task links), text between tool calls opening
// with the turn: src/components/ember/EmberTimeline.test.tsx; the rule: src/lib/ember.test.ts.

test("Ember's reply can be cited; Go to source opens the turn a folded text is in", async ({ page }) => {
  await enable();
  await openApp(page);
  await openChat(page);
  const chips = page.getByTestId("thread-composer").locator('[data-testid="prompt-tag"][data-tag-kind="cite"]');
  const last = replies(page).last();
  await expect(last).toContainText("the worker is still drafting");
  await dragSelect(page, last, "the worker is still drafting");
  await page.getByTestId("cite-button").click();
  await expect(page.getByTestId("cite-comment")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(chips).toHaveText(["the worker is still…"]);
  // A text the turn's fold hides is citable once the turn is open, and its chip opens the turn again.
  const turn = pane(page).getByTestId("thread-turn-header").filter({ hasText: "started 2 workers" }).getByRole("button");
  await wheelTo(page, turn);
  await turn.click();
  const note = pane(page).getByTestId("thread-text").filter({ hasText: "both can start now" });
  await dragSelect(page, note, "both can start now");
  await page.getByTestId("cite-button").click();
  await page.keyboard.press("Enter");
  await expect(chips).toHaveCount(2);
  await turn.click();
  await expect(note).toHaveCount(0);
  await chips.nth(1).click();
  await expect(page.getByTestId("cite-popover")).toBeVisible();
  await expect(turn).toHaveAttribute("aria-expanded", "true");
  await expect(note).toHaveCount(1);
});

// The dock (docs/notes/ember-thread-parity.md, PR 2): the row sitting above the composer with the chat's bridge, no
// agents strip, Working while Ember works and never a snooze segment, the bridge told the live turn's message:
// src/components/ember/EmberPane.test.tsx and EmberTimeline.test.tsx; the segments' rules: ComposerRow.test.tsx.
// What is left is the live list.

/** Ember live (`live=true`: a running turn with a queued message), its chat open. */
async function openLive(page: Page): Promise<void> {
  await mockPost("ember?enabled=true&live=true");
  await openApp(page);
  await emberRow(page).click();
  await expect(pane(page)).toBeVisible();
  await expect(pane(page).locator('[data-testid="thread-turn-header"][data-live]')).toBeVisible();
}

/** Wheels the chat up by `px`, so the list stops following its bottom. */
async function wheelUp(page: Page, px: number): Promise<void> {
  const box = await page.getByTestId("thread-timeline").boundingBox();
  if (!box) throw new Error("no timeline");
  await page.mouse.move(box.x + 300, box.y + 200);
  await page.mouse.wheel(0, -px);
}

const jumpShown = (page: Page) => pane(page).locator('[data-testid="thread-jump-bottom"][data-shown]');

test("live, the pill says Working with the live header's time; away from the bottom it adds Jump to bottom, which brings the chat back", async ({ page }) => {
  await openLive(page);
  const working = pane(page).getByTestId("pill-working");
  await expect(working).toBeVisible();
  // The pill's time is the header's (the same message, the same clock): read together.
  const times = () =>
    pane(page).evaluate((el) => {
      const head = el.querySelector('[data-testid="thread-turn-header"][data-live]');
      const spans = head ? [...head.querySelectorAll(".tabular-nums")] : [];
      const headTime = spans.at(-1)?.textContent ?? "";
      const pill = el.querySelector('[data-testid="pill-working"]')?.textContent ?? "";
      return { headTime, pillTime: pill.replace("Working", "").trim() };
    });
  await expect
    .poll(async () => {
      const t = await times();
      return t.headTime !== "" && t.headTime === t.pillTime;
    })
    .toBe(true);
  await expect(jumpShown(page)).toHaveCount(0);

  await wheelUp(page, 900);
  await expect(jumpShown(page)).toBeVisible();
  await expect(working).toBeVisible();
  await expect(pane(page).locator('[data-testid="thread-turn-header"][data-live]')).toHaveCount(0);
  await jumpShown(page).click();
  await expect(jumpShown(page)).toHaveCount(0);
  await expect(pane(page).locator('[data-testid="thread-turn-header"][data-live]')).toBeInViewport();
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
// src/components/ember/TaskPointer.test.tsx, EmberPane.test.tsx and BoardSurface.test.tsx.

// The board's sections, counts, cards, worker rows, a live new task and a worker row's click:
// src/components/ember/BoardSurface.test.tsx.
test("the sidebar row, the chat and the board panel share one WatchBoard stream", async ({ page }) => {
  await enable();
  await openApp(page);
  await openChat(page);
  await page.getByTestId("ember-board-toggle").click();
  await expect(board(page).getByTestId("ember-board-counts")).toBeVisible();
  expect((await openStreams())["EmberService/WatchBoard"]).toBe(1);
});

// The Scheduled list and its ×: unit-tested in src/components/ember/BoardSurface.test.tsx.

// A lead's team on the board, the row and the header: unit-tested in src/components/ember/BoardSurface.test.tsx,
// EmberRow.test.tsx and EmberPane.test.tsx.

// Needs input on the row (amber, the flame) and on the board's worker and card, and back to Working once
// answered: src/components/ember/EmberRow.test.tsx and BoardSurface.test.tsx.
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
// git ranges code): src/components/ember/EmberTimeline.test.tsx.

// The Board listed only in Ember's chat's panel: unit-tested in src/surfaces/ember.test.tsx.

// Settings › Ember (the nav flame, the worker-model chips): unit-tested in src/components/settings/WorkerModelsEditor.test.tsx.

// ---------- docs/notes/ember-fixes-2-gui.md ----------

// The header's and the row's counts, Needs input and timers: unit-tested in src/components/ember/EmberPane.test.tsx,
// EmberRow.test.tsx and TaskPointer.test.tsx.

// A budget stop on the row and the board: unit-tested in src/components/ember/EmberRow.test.tsx and BoardSurface.test.tsx.

// A task link's board title, glyph, tooltip and branch, and a rename reaching every link: unit-tested in
// src/components/ember/TaskPointer.test.tsx.

// A restart that cut Ember's turn (the line above the cut turn's gutter, Interrupted on the row, the line staying once
// Ember picks up): src/components/ember/EmberTimeline.test.tsx; finding the cut: src/lib/ember.test.ts (restartCuts).

// The board's ages, a done piece's outcome and branch, Worker for a repeated title and a lead's names: unit-tested in
// src/components/ember/BoardSurface.test.tsx.

// ---------- docs/notes/ember-fixes-3-board.md ----------

// An idle worker on a doing task (Worker idle, To check, Blocked) on the row, the header, the link and the board:
// unit-tested in src/components/ember/EmberRow.test.tsx, EmberPane.test.tsx, TaskPointer.test.tsx and BoardSurface.test.tsx.
