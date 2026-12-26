import { expect, test, type Page } from "@playwright/test";
import { commandsCurrent, infoCardOff, invocations, invokeAs, mockPost, openApp, resetMock, row, threadPrompt, threadsOpenAsTabs } from "./fixtures";
import { onStream } from "./streams";

/**
 * The subagent view, drawn as a thread, over the mock's scripted thread s-r1 "Agents panel" in its
 * "agents" state (mock/agents.ts): the done foreground Explore a0 (its work and report), the running
 * background "PR 1" a1 (a work log with a nested Agent call a1b, a running test and a streaming reply),
 * the running "PR 2" a2 and the failed a3 (a short log and its error, with its "Agent failed" note). The
 * view opens from the worker card, the strip's names, the thread info card's agent rows and the CLI
 * (thread.open --agent); Escape, the composer's Back, the crumb and the CLI (thread.agent.up) go back up.
 */


const view = (page: Page) => page.getByTestId("subagent-pane");
const threadPane = (page: Page) => page.getByTestId("thread-pane");
const agentLine = (page: Page, name: string) => threadPane(page).locator('[data-testid="thread-worker"][data-agent]').filter({ hasText: name });

/**
 * Counts the GUI's ThreadService.WatchThread sockets: entering a run and going back must keep
 * the one stream (ThreadPane's WatchedThread).
 */
function countWatches(page: Page): () => number {
  let n = 0;
  onStream(page, (procedure) => {
    if (procedure === "ThreadService/WatchThread") n++;
  });
  return () => n;
}

/** Records, from here on, whether "Loading the conversation…" ever shows (a restarted Watch would). */
async function watchForLoading(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __sawLoading?: boolean };
    w.__sawLoading = false;
    new MutationObserver(() => {
      if (document.body.textContent.includes("Loading the conversation")) w.__sawLoading = true;
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}

async function sawLoading(page: Page): Promise<boolean> {
  return page.evaluate(() => (window as unknown as { __sawLoading?: boolean }).__sawLoading === true);
}

async function openThread(page: Page): Promise<void> {
  await mockPost("thread?state=agents");
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(threadPane(page)).toBeVisible();
}

/** Open the ordinary work log under the card. */
async function unfoldTurn(page: Page): Promise<void> {
  const header = page.locator('[data-testid="thread-turn-header"]:not([data-live])').first();
  await header.locator("button.fold").click();
  await expect(header).not.toHaveAttribute("data-folded", "true");
}

/** The whole line opens a run even with the parent turn folded. */
async function openFromRow(page: Page, name: string): Promise<void> {
  await agentLine(page, name).click();
}

/** The view shows this run of s-r1, and the sidebar still has s-r1 selected. */
async function expectViewing(page: Page, runId: string, name: string): Promise<void> {
  await expect(view(page)).toHaveAttribute("data-run-id", runId);
  await expect(view(page)).toHaveAttribute("data-thread-id", "s-r1");
  await expect(page.getByTestId("subagent-name")).toHaveText(name);
  await expect(threadPane(page)).toHaveCount(0);
  await expect(row(page, "s:s-r1")).toHaveAttribute("aria-selected", "true");
}

/** Back at the parent: its timeline, its composer, the run gone from the content pane. */
async function expectParent(page: Page): Promise<void> {
  await expect(view(page)).toHaveCount(0);
  await expect(threadPane(page)).toBeVisible();
  await expect(threadPane(page)).toHaveAttribute("data-thread-id", "s-r1");
  await expect(threadPrompt(page)).toBeVisible();
}

test.beforeEach(async () => {
  await resetMock();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
  // The card off for threads never toggled (on by default), so its toggle shows it.
  await infoCardOff();
});

// The run's view (header, crumb, lineage, prompt, turn header and fold, its own rows, the nested
// run not openable, the composer card's words and chips, what is left out of it and its card):
// unit-tested in src/components/thread/SubagentPane.test.tsx, RunInfoCard.test.tsx and
// agentOpen.test.tsx. Left here: the parent's card, through
// thread.open --agent to the view, and what needs a browser's layout and keyboard below.
test("a running subagent opens read-only from the card above a folded turn", async ({ page }) => {
  await openThread(page);
  await openFromRow(page, "PR 1: daemon task frames");
  await expectViewing(page, "a1", "PR 1: daemon task frames");
  expect((await invocations()).filter((i) => i.name === "thread.open" && i.args.agent).map((i) => i.args)).toEqual([{ thread: "s-r1", agent: "a1" }]);
  await expect(page.getByTestId("subagent-composer")).toBeVisible();
  await expect(page.getByTestId("thread-composer")).toHaveCount(0);
});

test("from another thread, a run waits for the user to select its thread; on the thread they read, it shows nothing", async ({ page }) => {
  await mockPost("thread?state=agents");
  await openApp(page);
  await row(page, "s:s-1").click();
  const later = await invokeAs("s-1", "thread.open", { thread: "s-r1", agent: "a1" });
  expect(later.message).toContain("shows when the user next selects the thread");
  await expect(row(page, "s:s-1")).toHaveAttribute("aria-selected", "true");
  await row(page, "s:s-r1").click();
  await expectViewing(page, "a1", "PR 1: daemon task frames");

  await commandsCurrent(page); // Escape goes up once the view's own commands are listed
  await page.keyboard.press("Escape");
  await expectParent(page);
  const reading = await invokeAs("s-1", "thread.open", { thread: "s-r1", agent: "a2" });
  expect(reading.message).toContain("subagent run a2 not shown");
  expect(reading.message).toContain("--focus");
  await expect(view(page)).toHaveCount(0);
});

test("nothing jumps between a thread and its subagent: the composer card and the card keep their place", async ({ page }) => {
  await openThread(page);
  await page.getByTestId("thread-info-toggle").click();
  await expect(page.getByTestId("thread-info")).toBeVisible();
  await unfoldTurn(page);
  const composer = await page.getByTestId("thread-composer").boundingBox();
  const card = await page.getByTestId("thread-info-card").boundingBox();
  await openFromRow(page, "PR 1: daemon task frames");
  await expect(page.getByTestId("thread-info-card")).toHaveAttribute("data-read-only", "");
  expect(await page.getByTestId("subagent-composer").boundingBox()).toEqual(composer);
  expect((await page.getByTestId("thread-info-card").boundingBox())?.x).toBe(card?.x);
  // The same toggle and state: off here is off on the thread.
  await page.getByTestId("thread-info-toggle").click();
  await expect(page.getByTestId("thread-info")).toHaveCount(0);
  await commandsCurrent(page); // Escape goes up once the view's own commands are listed
  await page.keyboard.press("Escape");
  await expectParent(page);
  await expect(page.getByTestId("thread-info")).toHaveCount(0);
});

test("a finished run's chevron keeps its place on screen as its work opens", async ({ page }) => {
  await openThread(page);
  await openFromRow(page, "Find the header chip pattern");
  const header = view(page).getByTestId("thread-turn-header");
  await expect(header).toHaveAttribute("data-folded", "true");
  await expect(header).toBeVisible();
  const before = await header.boundingBox();
  await header.locator("button.fold").click();
  await expect(header).not.toHaveAttribute("data-folded", "true");
  await expect(view(page).getByTestId("thread-group")).toBeVisible();
  expect((await header.boundingBox())?.y).toBe(before?.y);
});

test("on a narrow pane the toggle floats the card, and Escape closes it before it goes up", async ({ page }) => {
  await page.setViewportSize({ width: 980, height: 800 });
  await openThread(page);
  await openFromRow(page, "PR 1: daemon task frames");
  await expect(view(page)).toBeVisible(); // the thread's own pane has the same toggle
  await expect(page.getByTestId("thread-info")).toHaveCount(0);
  await page.getByTestId("thread-info-toggle").click();
  const overlay = page.getByTestId("thread-info-overlay");
  await expect(overlay).toBeVisible();
  await expect(overlay.getByTestId("thread-info-card")).toHaveAttribute("data-read-only", "");
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);
  await expect(view(page)).toBeVisible();
  await commandsCurrent(page); // Escape goes up once the view's own commands are listed
  await page.keyboard.press("Escape");
  await expectParent(page);
});

test("Escape goes back to the parent, the thread still selected, its one Watch kept and no reload", async ({ page }) => {
  const watches = countWatches(page);
  await openThread(page);
  await expect(page.getByTestId("thread-user")).toBeVisible();
  await unfoldTurn(page);
  await threadPrompt(page).click();
  await page.keyboard.type("half a thought");
  const before = watches();
  expect(before).toBeGreaterThan(0);
  await watchForLoading(page);

  await openFromRow(page, "PR 1: daemon task frames");
  await expectViewing(page, "a1", "PR 1: daemon task frames");
  // The view takes the keyboard when it opens: Escape goes straight back.
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? "")).toBe("subagent-pane");
  // Escape closes the palette first (the view does not steal it), then goes up.
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("palette")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("palette")).toHaveCount(0);
  await expect(view(page)).toBeVisible();
  await view(page).click({ position: { x: 300, y: 200 } });
  await page.keyboard.press("Escape");
  await expectParent(page);
  // The thread kept: the sidebar selection, its conversation (no reload), the prompt has the keyboard.
  await expect(row(page, "s:s-r1")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("thread-user").first()).toContainText("Build the agents panel");
  await expect(threadPane(page)).toContainText("Both PRs are building in the background");
  await expect(threadPrompt(page)).toBeFocused();
  await expect(threadPrompt(page)).toContainText("half a thought");
  // A visit to one of its runs is not leaving the thread: the turn the reader unfolded stays open.
  await expect(page.locator('[data-testid="thread-turn-header"]:not([data-live])').first()).not.toHaveAttribute("data-folded", "true");
  await expect(agentLine(page, "PR 1: daemon task frames")).toBeVisible();
  expect(await sawLoading(page)).toBe(false);
  expect(watches()).toBe(before);
  // Escape in the parent's prompt does not reopen anything.
  await page.keyboard.press("Escape");
  await expect(view(page)).toHaveCount(0);
  expect(watches()).toBe(before);
});

// The composer's Back, the crumb and the note's name going up: unit-tested in src/components/thread/SubagentPane.test.tsx

// A strip name opening its run (agentOpen.test.tsx), the card's agent rows opening theirs, the
// finished under Previous agents (src/components/threadinfo/LineageAgents.test.tsx), and the done
// Explore's view (done status, lineage, its group, its report once): SubagentPane.test.tsx.

// The run ending while viewed (done in place, its report, no handback row): unit-tested in
// src/components/thread/SubagentPane.test.tsx and src/lib/subagentView.test.ts.

test("a failed run opens from the card even with the work log expanded, with no duplicate call or note", async ({ page }) => {
  await openThread(page);
  await unfoldTurn(page);
  await expect(threadPane(page).locator('[data-tool="Agent"]')).toHaveCount(0);
  await expect(page.getByTestId("thread-agent-note")).toHaveCount(0);
  await openFromRow(page, "Screenshot the panel in Wails");
  await expectViewing(page, "a3", "Screenshot the panel in Wails");
  await expect(page.getByTestId("thread-turn-header")).toHaveAttribute("data-status", "failed");
});

// Selecting another thread drops the view: unit-tested in src/stores/subagentView.test.ts

// thread.open --agent from the CLI showing the run and thread.agent.up going back: src/stores/subagentView.test.ts ("UiIntent.ShowAgentRun shows the run, ShowView agent.up leaves it"); the palette not listing it: subagentView.test.ts and internal/command/palette_test.go; Back to Parent's Esc: src/keys/chord.test.ts; nested and unknown runs refused: internal/command/commands_agents_view_test.go.

async function openMixed(page: Page): Promise<void> {
  await mockPost("thread?state=agents");
  const { id } = (await mockPost("multi-thread?projects=repo-cf&name=Verify+the+panel+in+WebKit&createdBy=s-r1")) as { id: string };
  await mockPost(`thread/status?id=${id}&status=busy`);
  await openApp(page);
  await row(page, "s:s-r1").click();
  await unfoldTurn(page);
  await expect(page.getByTestId("thread-workers")).toContainText("Verify the panel");
}

test("a narrow mixed card keeps both counts and aligns its clocks in one-line rows", async ({ page }) => {
  await openMixed(page);
  const card = page.getByTestId("thread-workers");
  await expect(card.locator(".ttl")).toHaveText("Working with 1 thread and 4 subagents");
  const extra = await page.evaluate(() => window.innerWidth - (document.querySelector('[data-testid="thread-pane"]')?.getBoundingClientRect().width ?? 0));
  await page.setViewportSize({ width: Math.round(400 + extra), height: 920 });
  const pin = page.getByTestId("thread-workers-pin");
  await expect(pin.locator(".compact-ttl")).toBeVisible();
  await expect(pin.locator(".compact-ttl")).toHaveText("1 thread + 4 subagents");
  const rows = await card.locator(".wl").evaluateAll((els) => els.map((el) => ({
    right: el.querySelector(".tm")?.getBoundingClientRect().right,
    height: el.getBoundingClientRect().height,
    overflow: el.scrollWidth > el.clientWidth,
  })));
  expect(rows).toHaveLength(5);
  for (const line of rows) expect(line).toEqual({ right: rows[0]?.right, height: 25, overflow: false });
});

for (const scheme of ["dark", "light"] as const) {
  test(`mixed worker card screenshot (${scheme})`, async ({ page }) => {
    test.skip(!process.env.SHOTS, "SHOTS=<dir> only");
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1160, height: 920 });
    await openMixed(page);
    await page.mouse.move(10, 10);
    await page.getByTestId("thread-timeline").screenshot({ path: `${String(process.env.SHOTS)}/mixed-${scheme}.png` });
  });
}
