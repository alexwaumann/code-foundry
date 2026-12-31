import { expect, test } from "@playwright/test";
import { mockPost, openApp, resetMock, row, threadPrompt } from "./fixtures";

// Actions: a Projects page checkout's Run action submenu (the thread header's Play menu is gone),
// the thread info card's action row, the editor dialog, and a run's bottom-panel tab with its
// command echo and status line. Mock seeds (mock/actions.ts): code-foundry (s-1's project) has Dev
// (runs until stopped), Test (exits 1 after ~2.6 s), Check, Build, Install deps (on worktree
// create) and Debug daemon (ignores SIGHUP: Stop ends it with 137 after ~3 s); every other project
// has none.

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
test("a failed worktree-create run's output at a narrow window: where it ran keeps to one line, the buttons stay in the window", async ({ page }) => {
  await openApp(page);
  await mockPost("action/setup?thread=s-1&code=1");
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Install deps exited with code 1." });
  await toast.getByRole("button", { name: "Open" }).click();
  const out = page.getByTestId("action-run-dialog");
  await expect(out.getByTestId("action-run-output")).not.toBeEmpty();
  await page.setViewportSize({ width: 360, height: 800 });
  const place = out.getByTestId("action-run-place");
  await expect.poll(async () => (await place.boundingBox())?.height ?? 0).toBeLessThan(24);
  for (const name of ["Close", "Run in terminal"]) {
    const b = await out.getByRole("button", { name }).boundingBox();
    expect(b && b.x >= 0 && b.x + b.width <= 360, `${name} is in the window`).toBe(true);
  }
});

// A press on a toast's button leaves the keyboard where it was (components/ui/sonner.tsx): the card
// took it, and sonner's hand-back to the prompt ran inside the dialog's own move and won.
test("the failure toast's Open, pressed with the keyboard in the prompt, gives the dialog the keyboard", async ({ page }) => {
  await openApp(page);
  await row(page, "s:s-1").click();
  const prompt = threadPrompt(page);
  await prompt.click();
  await expect(prompt).toBeFocused();
  await mockPost("action/setup?thread=s-1&code=1");
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Install deps exited with code 1." });
  await toast.getByRole("button", { name: "Open" }).click();
  const out = page.getByTestId("action-run-dialog");
  await expect(out).toBeFocused();
});
