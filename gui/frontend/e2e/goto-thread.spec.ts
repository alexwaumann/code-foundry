import { expect, test, type Page } from "@playwright/test";
import { appPath, mockUrl, resetMock, threadPrompt } from "./fixtures";

/**
 * Go to Thread (thread.goto; docs/notes/palette-go-to-thread.md), only what needs a browser:
 * the palette reaching the page, Escape handing the keyboard back to the prompt that had it,
 * and Enter opening a thread that lives in another space (the window switches to it). The
 * rows, their order, matching, dimming and which thread Enter or a click opens are vitest
 * (lib/gotoThread.test.ts, components/palette/GotoThread.test.tsx).
 */

type Tab = { id: string; kind: string; thread: string };
type Node = { t: "pane"; id: string; tabs: Tab[]; active: string } | { t: "split"; id: string; dir: "row"; kids: Node[]; sizes: number[] };

const thread = (id: string): Tab => ({ id: `t-${id}`, kind: "thread", thread: id });
const pane = (id: string, tabs: Tab[]): Node => ({ t: "pane", id, tabs, active: tabs[0]?.id ?? "" });

/** Main shows s-1; Release shows s-2 ("Port renderer"), which lives there. */
async function seed(): Promise<void> {
  const spaces = [
    { id: "sp-main", name: "Main", root: pane("p-1", [thread("s-1")]), focus: "p-1", mru: [] },
    { id: "sp-rel", name: "Release", root: pane("p-8", [thread("s-2")]), focus: "p-8", mru: [] },
  ];
  const state = { v: 1, spaces, current_space: "sp-main", default_space: "sp-main", threads: { "s-2": { space: "sp-rel" } } };
  const res = await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) });
  expect(res.ok).toBe(true);
}

async function openShell(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(appPath);
  await expect(page.getByTestId("shell-grid")).toHaveAttribute("data-space-id", "sp-main");
}

/** cmd+k, then the palette's Go to Thread. */
async function openGoto(page: Page): Promise<void> {
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("go to thread");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("palette")).toHaveAttribute("data-mode", "threads");
  await expect(page.getByTestId("goto-input")).toBeFocused();
}

test.beforeEach(async () => {
  await resetMock();
  await seed();
});

test("Escape hands the keyboard back; Enter opens a thread in another space with its prompt focused", async ({ page }) => {
  await openShell(page);
  await threadPrompt(page).click();
  await expect(threadPrompt(page)).toBeFocused();

  await openGoto(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("palette")).toHaveCount(0);
  await expect(threadPrompt(page)).toBeFocused();

  await openGoto(page);
  await page.keyboard.type("port");
  await expect(page.locator('[data-testid="goto-row"][aria-selected="true"]')).toHaveAttribute("data-key", "s-2");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("palette")).toHaveCount(0);
  await expect(page.getByTestId("shell-grid")).toHaveAttribute("data-space-id", "sp-rel");
  await expect(page.locator('[data-testid="shell-pane"][data-pane-id="p-8"]').getByTestId("composer-input")).toBeFocused();
});
