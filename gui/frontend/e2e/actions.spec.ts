import { expect, test } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

// Actions (docs/notes/actions-2-gui.md): a Projects page checkout's Run action submenu (the thread
// header's Play menu is gone, docs/notes/thread-header-crumb.md), the thread info card's
// action row, the editor dialog, and a run's bottom-panel tab with its command echo and
// status line. Mock seeds
// (mock/actions.ts): code-foundry (s-1's project) has Dev (runs until stopped), Test
// (exits 1 after ~2.6 s), Check, Build, Install deps (on worktree create) and Debug daemon
// (ignores SIGHUP: Stop ends it with 137 after ~1.5 s); every other project has none.

test.beforeEach(async () => {
  await resetMock();
});

// The submenu's items, their gear, Add action, a run from a checkout, add/edit/delete: src/components/actions/CheckoutActions.test.tsx;
// the gear's split hover: e2e/thread-info.spec.ts (the same GearMenuItem).

// The card's action menu and a run's tab (its echo, Running, the failure, Rerun, no exit overlay, no
// toast): src/components/threadinfo/PlaceGroup.actions.test.tsx, src/components/bottom/BottomPanel.test.tsx
// ("an action run's tab"), src/components/actions/ActionRunDialog.test.tsx (a user's run does not toast).
// A project without actions, the icon tiles, add/edit/delete and a checkout row's run and the project
// menu's New action: src/components/actions/CheckoutActions.test.tsx and ActionDialog.test.tsx.
// Stop, Rerun, ×, Stop on a run that ignores SIGHUP, and an agent's run: BottomPanel.test.tsx.

// The toast, Open selecting the thread, the dialog's heading, meta, output and Run in terminal, a
// passing setup staying quiet and the failure toast's ×: src/components/actions/ActionRunDialog.test.tsx.
test("a failed worktree-create run's output at a narrow window: the meta on one line, the path giving way in the middle", async ({ page }) => {
  await openApp(page);
  await mockPost("action/setup?thread=s-1&code=1");
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Install deps exited with code 1." });
  await toast.getByRole("button", { name: "Open" }).click();
  const out = page.getByTestId("action-run-dialog");
  await expect(out.getByTestId("action-run-output")).not.toBeEmpty();
  // Narrow: the status stays on one line and the path gives way in the middle, keeping its
  // last folder (the worktree's branch folder) whole.
  await page.setViewportSize({ width: 360, height: 800 });
  const meta = out.getByTestId("action-run-meta");
  await expect.poll(async () => (await meta.boundingBox())?.height ?? 0).toBeLessThan(24);
  const tail = out.getByTestId("action-run-path").locator("span").last();
  await expect(tail).toHaveText("code-foundry");
  expect(await tail.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await out.getByTestId("action-run-path").locator("span").first().evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
});
