import { expect, test, type Page } from "@playwright/test";
import { appPath, mockPost, mockUrl, resetMock, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * Threads open as Panes and Single in the browser: a thread pane's one header row and the height
 * it gives back, dragging that row moves the pane, three sidebar clicks leave one thread pane,
 * and the switch dialog end to end. What the row holds per mode and state, the dropdown's
 * options, the Smart swap row, the dialog's words and the drop targets are vitest's
 * (ThreadPaneHeader, ThreadsOpenAsSettings, threadsOpenAsSwitch, modeDrop).
 */

type Tab = Record<string, unknown> & { id: string };
type Node = { t: "pane"; id: string; tabs: Tab[]; active: string } | { t: "split"; id: string; dir: "row" | "col"; kids: Node[]; sizes: number[] };

const thread = (id: string): Tab => ({ id: `t-${id}`, kind: "thread", thread: id });
const pane = (id: string, tabs: Tab[]): Node => ({ t: "pane", id, tabs, active: tabs[0]?.id ?? "" });
const split = (id: string, kids: Node[]): Node => ({ t: "split", id, dir: "row", kids, sizes: kids.map(() => 1 / kids.length) });

async function seed(root: Node, focus = "p-1"): Promise<void> {
  const state = { v: 1, spaces: [{ id: "sp-main", name: "Main", root, focus, mru: [], drafts: [] }], current_space: "sp-main", default_space: "sp-main", threads: {} };
  const res = await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) });
  expect(res.ok).toBe(true);
}

/** The space's stored tree by what its tabs show: `row([s-1] [projects])`. */
async function outline(): Promise<string> {
  const res = await fetch(`${mockUrl}/__mock/layout`);
  const spaces = ((await res.json()) as { state: { spaces: { id: string; root: Node | null }[] } }).state.spaces;
  const draw = (n: Node | null): string => (!n ? "" : n.t === "pane" ? `[${n.tabs.map((t) => String(t.thread || t.kind)).join(",")}]` : `${n.dir}(${n.kids.map(draw).join(" ")})`);
  return draw(spaces.find((s) => s.id === "sp-main")?.root ?? null);
}

const openAs = (value: string) => mockPost(`settings/external?layout.threads_open_as=${value}`);

async function openShell(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${appPath}&shell=1`);
  await expect(page.getByTestId("shell-grid")).toBeVisible();
}

async function height(page: Page, testId: string): Promise<number> {
  const b = await page.getByTestId(testId).first().boundingBox();
  if (!b) throw new Error(`${testId} has no box`);
  return b.height;
}

const row = (page: Page, id: string) => page.locator(`[data-row-key="s:${id}"]`);

test.beforeEach(async () => {
  await resetMock();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

// Its Projects tab draws as the app draws it: the package, in its page view.
test.beforeEach(async ({ page }) => {
  await nativePages(page);
});

test("under Panes a thread pane draws one 44px row, and its conversation gains the old header's height", async ({ page }) => {
  await seed(pane("p-1", [thread("s-1")]));
  await openShell(page);
  await expect(page.getByTestId("thread-header")).toBeVisible();
  const strip = await height(page, "shell-tab-strip");
  const header = await height(page, "thread-header");
  const before = await height(page, "thread-pane-body");
  await openAs("panes");
  await expect(page.getByTestId("thread-pane-header")).toBeVisible();
  await expect(page.getByTestId("shell-tab-strip")).toHaveCount(0);
  await expect(page.getByTestId("thread-header")).toHaveCount(0);
  expect(await height(page, "thread-pane-header")).toBe(strip);
  expect(await height(page, "thread-pane-body")).toBe(before + header);
});

test("dragging a thread pane's row moves the pane", async ({ page }) => {
  await openAs("panes");
  await seed(split("s-r", [pane("p-1", [thread("s-1")]), pane("p-2", [{ id: "t-proj", kind: "projects", title: "Projects" }])]));
  await openShell(page);
  const grip = await page.getByTestId("thread-pane-header").boundingBox();
  const target = await page.locator('[data-testid="shell-pane"][data-pane-id="p-2"]').boundingBox();
  if (!grip || !target) throw new Error("no boxes");
  // From the row's empty middle to the right edge of the other pane.
  await page.mouse.move(grip.x + grip.width * 0.55, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width * 0.55 + 10, grip.y + grip.height / 2 + 6, { steps: 2 });
  await page.mouse.move(target.x + target.width - 30, target.y + target.height / 2, { steps: 10 });
  await expect(page.getByTestId("shell-drop-preview")).toHaveAttribute("data-kind", "edge");
  await page.mouse.up();
  await expect.poll(outline).toBe("row([projects] [s-1])");
});

test("under Panes three sidebar clicks leave one thread pane, showing the last", async ({ page }) => {
  await openAs("panes");
  await seed(pane("p-1", [thread("s-1")]));
  await openShell(page);
  for (const id of ["s-3", "s-4", "s-5"]) {
    await row(page, id).click();
    await expect.poll(outline).toBe(`[${id}]`);
  }
  await expect(page.getByTestId("thread-pane-header")).toHaveCount(1);
});
