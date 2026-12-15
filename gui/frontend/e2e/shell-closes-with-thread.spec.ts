import { expect, test, type Page } from "@playwright/test";
import { appPath, mockPost, mockUrl, resetMock, threadsOpenAsTabs } from "./fixtures";

/**
 * The row under a linked tab's strip with its "Closes with thread" switch
 * (docs/notes/tab-closes-with-thread.md), against the mock. What only a browser shows: the row's
 * real geometry as the pane narrows: at the pane's 480px minimum a long name is cut and the
 * switch keeps its words; in a 300px terminal-only pane the words drop, the switch and Reset stay,
 * and nothing spills past the row. The order things give way, the switch's state and the verb it
 * runs are vitest's (shell/linkedRowFit.test.ts, components/shell/closesWithThread.test.tsx).
 */

type Node = { t: "pane"; id: string; tabs: Record<string, unknown>[]; active: string } | { t: "split"; id: string; dir: "row" | "col"; kids: Node[]; sizes: number[] };

const SLUG = "alexwaumann/code-foundry";
const LONG = "Treat a gateway error that comes back at once as the network";
const thread = (id: string) => ({ id: `t-${id}`, kind: "thread", thread: id });
const pr = { id: "t-pr", kind: "pullrequest", thread: "s-1", params: { slug: SLUG, number: "1853" }, title: "#1853" };
// s-1's shell in the mock (mock/world.ts t-s1-shell).
const term = { id: "t-term", kind: "terminal", thread: "s-1", params: { terminal: "t-s1-shell" } };
const pane = (id: string, tabs: Record<string, unknown>[], active = String(tabs[0]?.id)): Node => ({ t: "pane", id, tabs, active });

async function seed(root: Node, focus: string): Promise<void> {
  const state = { v: 1, spaces: [{ id: "sp-main", name: "Main", root, focus, mru: [] }], current_space: "sp-main", default_space: "sp-main" };
  const res = await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) });
  expect(res.ok).toBe(true);
}

/** Renames s-1 as the user does, with the app's own context: without a view in it the daemon asks "Run this?" first. */
async function renameS1(page: Page, name: string): Promise<void> {
  await page.evaluate(`Promise.all([__cfModule("/src/stores/commands.ts"), __cfModule("/src/stores/context.ts")]).then(([commands, context]) =>
    commands.runCommandForResult("thread.rename", ${JSON.stringify({ name })}, { quiet: true, ctx: context.getUiContext({ kind: "thread", id: "s-1" }) }))`);
}

const paneEl = (page: Page, id: string) => page.locator(`[data-testid="shell-pane"][data-pane-id="${id}"]`);

/** The thread's pane beside a right pane of `width` px holding tabs (the split's sizes from the grid's width). */
async function besideAt(page: Page, tabs: Record<string, unknown>[], width: number): Promise<void> {
  await seed({ t: "split", id: "s-r", dir: "row", kids: [pane("p-1", [thread("s-1")]), pane("p-2", tabs)], sizes: [0.6, 0.4] }, "p-1");
  await expect(paneEl(page, "p-2")).toBeVisible();
  const grid = await page.getByTestId("shell-grid").boundingBox();
  const right = await paneEl(page, "p-2").boundingBox();
  const left = await paneEl(page, "p-1").boundingBox();
  if (!grid || !right || !left) throw new Error("no geometry");
  const room = left.width + right.width;
  const f = width / room;
  await seed({ t: "split", id: "s-r", dir: "row", kids: [pane("p-1", [thread("s-1")]), pane("p-2", tabs)], sizes: [1 - f, f] }, "p-1");
  await expect.poll(async () => Math.round((await paneEl(page, "p-2").boundingBox())?.width ?? 0)).toBeGreaterThanOrEqual(width - 2);
}

async function openShell(page: Page): Promise<void> {
  await page.goto(`${appPath}&shell=1`);
  await expect(page.getByTestId("shell-grid")).toBeVisible();
  await renameS1(page, LONG);
  await expect(page.getByText(LONG).first()).toBeAttached();
}

/** Whether `inner` lies inside `outer` (1px of rounding). */
async function inside(page: Page, inner: string, outer: string): Promise<boolean> {
  const a = await page.locator(inner).boundingBox();
  const b = await page.locator(outer).boundingBox();
  return !!a && !!b && a.x >= b.x - 1 && a.x + a.width <= b.x + b.width + 1;
}

test.beforeEach(async () => {
  await resetMock();
  await threadsOpenAsTabs();
});

test("at the pane's minimum a long name is cut and the switch keeps its words; a 300px terminal pane keeps only the switch and Reset", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openShell(page);
  await mockPost(`link-pr?thread=s-1&slug=${SLUG}&number=1853`);

  await besideAt(page, [pr], 480);
  const row = '[data-pane-id="p-2"] [data-testid="shell-linked-row"]';
  await expect(page.locator(row)).toHaveAttribute("data-words");
  const name = page.locator(`${row} [data-testid="shell-linked-row-name"]`);
  expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(page.locator(`${row} [data-testid="shell-linked-row-closes-words"]`)).toBeVisible();
  expect(await inside(page, `${row} [data-testid="shell-linked-row-closes-switch"]`, row)).toBe(true);
  for (const part of ["shell-linked-row-link", "shell-linked-row-closes-words", "shell-linked-row-closes-switch"]) expect(await inside(page, `${row} [data-testid="${part}"]`, row), part).toBe(true);

  // A terminal that left its thread's folder, alone in a 300px pane.
  await mockPost("terminal/facts?id=t-s1-shell&foreground=make%20dev&liveCwd=/tmp");
  await besideAt(page, [term], 300);
  await expect(page.locator(row)).not.toHaveAttribute("data-words");
  await expect(page.locator(`${row} [data-testid="shell-linked-row-closes-words"]`)).toHaveCount(0);
  await expect(page.locator(`${row} [data-testid="terminal-cwd-reset"]`)).toBeVisible();
  await expect(page.locator(`${row} [data-testid="shell-linked-row-link"]`)).toContainText("Terminal of");
  for (const part of ["shell-linked-row-closes-switch", "terminal-cwd-reset"]) expect(await inside(page, `${row} [data-testid="${part}"]`, row)).toBe(true);
  // The switch names itself in a tooltip once its words are gone.
  await page.locator(`${row} [data-testid="shell-linked-row-closes-switch"]`).hover();
  await expect(page.getByRole("tooltip")).toHaveText("Closes with thread");
});
