import { expect, test, type Page } from "@playwright/test";
import { invokeAs, mockPost, openApp, resetMock, row, threadsOpenAsTabs } from "./fixtures";

/**
 * thread.open --item (stores/itemReveal.ts): the thread's conversation scrolled to one of its
 * items, the row that shows it at the top of the list, over the mock's scripted "long" thread
 * (forty finished turns, folded: a message, a command, an answer). Which row shows an item, and
 * when the window waits: unit-tested in src/lib/threadTimeline.test.ts and
 * src/stores/itemReveal.test.ts.
 */

/** The room above the first row when the list is scrolled to a row (Timeline.tsx scrollPaddingStart). */
const TOP_ROOM = 16;

interface Item {
  id: string;
  kind: string;
  ordinal: number;
}

test.beforeEach(async () => {
  await resetMock();
  await mockPost("thread?state=long");
});

/** The thread's items, oldest first, as thread.read gives them. */
async function items(): Promise<Item[]> {
  const res = await invokeAs("", "thread.read", { thread: "s-r1", limit: "0" });
  expect(res.ok).toBe(true);
  return (JSON.parse(res.resultJson) as { items: Item[] }).items;
}

/** The fifth turn, far above the bottom the list opens at: its items, from its message to its turn end. */
async function fifthTurn(): Promise<Item[]> {
  const turns: Item[][] = [[]];
  for (const it of await items()) {
    turns[turns.length - 1]?.push(it);
    if (it.kind === "turn-end") turns.push([]);
  }
  return turns[4] ?? [];
}

/** How far the row of the list's top edge is from it, and that row's type and turn. */
async function topRow(page: Page): Promise<{ gap: number; type: string; turn: string }> {
  return page.getByTestId("thread-timeline").evaluate((list) => {
    const top = list.getBoundingClientRect().top;
    const rows = Array.from(list.querySelectorAll<HTMLElement>("[data-index]")).map((el) => ({ el, gap: el.getBoundingClientRect().top - top }));
    const first = rows.filter((r) => r.gap > -1).sort((a, b) => a.gap - b.gap)[0];
    return { gap: Math.round(first?.gap ?? -1), type: first?.el.dataset.rowType ?? "", turn: first?.el.dataset.turn ?? "" };
  });
}

/** How far an item's row is below the list's top; null when it is not drawn. */
async function rowGap(page: Page, itemId: string): Promise<number | null> {
  return page.getByTestId("thread-timeline").evaluate((list, id) => {
    const el = list.querySelector(`[data-find-item="${CSS.escape(id)}"], [data-cite-item="${CSS.escape(id)}"]`)?.closest("[data-index]");
    return el ? Math.round(el.getBoundingClientRect().top - list.getBoundingClientRect().top) : null;
  }, itemId);
}

async function showThread(page: Page): Promise<void> {
  await row(page, "s:s-r1").click();
  await expect(page.getByTestId("thread-timeline").locator("[data-row-type]").first()).toBeVisible();
}

test("from the CLI, the thread on screen scrolls to the message, its row at the top", async ({ page }) => {
  await openApp(page);
  await showThread(page);
  const [first] = await fifthTurn();
  if (!first) throw new Error("no first message");
  // The list follows the bottom: the message is far out of sight, not even drawn.
  expect(await rowGap(page, first.id)).toBeNull();

  const res = await invokeAs("", "thread.open", { thread: "s-r1", item: `#${String(first.ordinal)}` });
  expect(res.ok).toBe(true);
  expect(res.message).toContain(`; at item ${first.id}`);
  // Under the list's top room (its scroll padding), as the prompt rail's jump puts a message.
  await expect.poll(() => rowGap(page, first.id)).toBe(TOP_ROOM);
});

test("an item that a folded turn hides: the turn opens and the row that shows it is at the top", async ({ page }) => {
  await openApp(page);
  await showThread(page);
  const turn = await fifthTurn();
  const call = turn.find((it) => it.kind === "tool-call");
  if (!call || !turn[0]) throw new Error("no tool call in the first turn");
  const header = page.getByTestId("thread-timeline").locator(`[data-row-type="header"][data-turn="${turn[0].id}"]`);

  expect((await invokeAs("", "thread.open", { thread: "s-r1", item: call.id })).ok).toBe(true);
  await expect.poll(() => topRow(page)).toEqual({ gap: TOP_ROOM, type: "tool", turn: turn[0].id });
  await expect(header.getByRole("button", { expanded: true })).toBeVisible();
});

test("from another thread, the tab opens where the user is not, and shows the message when they go there", async ({ page }) => {
  // As tabs, a thread's open of another adds a tab behind the one the user reads.
  await threadsOpenAsTabs();
  await openApp(page);
  await row(page, "s:s-1").click();
  const [first] = await fifthTurn();
  if (!first) throw new Error("no first message");

  expect((await invokeAs("s-1", "thread.open", { thread: "s-r1", item: first.id })).ok).toBe(true);
  // A thread's open leaves the user where they are.
  await expect(page.locator('[data-testid="thread-pane"][data-thread-id="s-r1"]')).toBeHidden();
  await showThread(page);
  await expect.poll(() => rowGap(page, first.id)).toBe(TOP_ROOM);
});

test("from another thread, the thread the user is reading stays where it is; with --focus it goes to the message", async ({ page }) => {
  await openApp(page);
  await showThread(page);
  const [first] = await fifthTurn();
  if (!first) throw new Error("no first message");
  const before = await topRow(page);

  const res = await invokeAs("s-1", "thread.open", { thread: "s-r1", item: first.id });
  expect(res.ok).toBe(true);
  expect(res.message).toContain(`item ${first.id} not shown`);
  expect(res.message).toContain("--focus");
  // The window was sent nothing (the message says so): the list is where it was.
  expect(await topRow(page)).toEqual(before);

  expect((await invokeAs("s-1", "thread.open", { thread: "s-r1", item: first.id, focus: "true" })).ok).toBe(true);
  await expect.poll(() => rowGap(page, first.id)).toBe(TOP_ROOM);
});

test("an item the thread does not have is refused, and the list stays where it was", async ({ page }) => {
  await openApp(page);
  await showThread(page);
  const before = await topRow(page);
  const res = await invokeAs("", "thread.open", { thread: "s-r1", item: "#999" });
  expect(res.ok).toBe(false);
  expect(res.message).toContain("the thread has no item #999");
  expect(await topRow(page)).toEqual(before);
});
