import { expect, test, type Page } from "@playwright/test";
import { appPath, mockPost, mockUrl, resetMock } from "./fixtures";

/**
 * A thread pane's "+" in the browser (docs/notes/thread-pane-plus-menu.md): under Panes, New
 * thread beside opens a composer in a new pane on the right that takes the focus, the thread
 * staying where it was. The menu's contents per mode, its name and the verb it runs are vitest's
 * (components/shell/threadPanePlus.test.tsx); the daemon's rule is Go's (TestNewThreadBeside).
 */

type Tab = Record<string, unknown> & { id: string };
type Node = { t: "pane"; id: string; tabs: Tab[]; active: string } | { t: "split"; id: string; dir: "row" | "col"; kids: Node[]; sizes: number[] };

const pane = (id: string, tabs: Tab[]): Node => ({ t: "pane", id, tabs, active: tabs[0]?.id ?? "" });
const thread: Tab = { id: "t-s-1", kind: "thread", thread: "s-1" };

async function seed(root: Node): Promise<void> {
  const state = { v: 1, spaces: [{ id: "sp-main", name: "Main", root, focus: "p-1", mru: [], drafts: [] }], current_space: "sp-main", default_space: "sp-main", threads: {} };
  const res = await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) });
  expect(res.ok).toBe(true);
}

/** The space's stored tree by what its tabs show: `row([s-1] [compose])`. */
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
  await expect(page.getByTestId("thread-pane-header").first()).toBeVisible();
}

test.beforeEach(async () => {
  await resetMock();
});

test("under Panes, New thread beside opens a composer in a new pane on the right that takes the focus", async ({ page }) => {
  await openAs("panes");
  await seed(pane("p-1", [thread]));
  await openShell(page);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.getByRole("menuitem", { name: "New thread beside" }).click();
  await expect.poll(outline).toBe("row([s-1] [compose])");
  const composerPane = page.locator('[data-testid="shell-pane"]').filter({ has: page.locator('[data-testid="thread-pane-header"][data-kind="compose"]') });
  await expect(composerPane.locator(":focus")).toHaveCount(1);
});
