import { expect, test, type Page } from "@playwright/test";
import { appPath, mockUrl, resetMock, threadPrompt } from "./fixtures";

/**
 * Go to Pull Request (pr.goto; docs/notes/palette-go-to-pull-request.md), only what needs a
 * browser: keystrokes typed fast into cmd+k surviving the switch to the page (none lost, the
 * caret after them), Backspace back to a focused command list, and Enter handing the keyboard
 * to the pull request's tab. The rows, their order, statuses, the jump's rule and what Enter
 * opens are vitest (lib/gotoPullRequest.test.ts, components/palette/GotoPullRequest.test.tsx).
 * SHOTS=<dir> saves the PR's screenshots (WebKit, 1400x900 at 2x, dark and light).
 */

const field = (page: Page) => page.getByTestId("palette").getByRole("combobox");

/** One space showing s-1, so a thread's prompt has the keyboard before cmd+k. */
async function seed(): Promise<void> {
  const root = { t: "pane", id: "p-1", tabs: [{ id: "t-s-1", kind: "thread", thread: "s-1" }], active: "t-s-1" };
  const state = { v: 1, spaces: [{ id: "sp-main", name: "Main", root, focus: "p-1", mru: [] }], current_space: "sp-main", default_space: "sp-main", threads: {} };
  const res = await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) });
  expect(res.ok).toBe(true);
}

async function openShell(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(appPath);
  await expect(page.getByTestId("shell-grid")).toBeVisible();
}

test.beforeEach(async () => {
  await resetMock();
  await seed();
});

test("typed fast into cmd+k, a number becomes the page's query whole; Backspace goes back; Enter opens the tab", async ({ page }) => {
  await openShell(page);
  await threadPrompt(page).click();

  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("palette")).toHaveAttribute("data-mode", "commands");
  // No delay between the keys: the switch happens after the first.
  await page.keyboard.type("#14");
  await expect(page.getByTestId("palette")).toHaveAttribute("data-mode", "pullrequests");
  await expect(field(page)).toHaveValue("#14");
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("2");
  await expect(field(page)).toHaveValue("#142");
  expect(await field(page).evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([4, 4]);

  for (let i = 0; i < 4; i++) await page.keyboard.press("Backspace");
  await expect(page.getByTestId("palette")).toHaveAttribute("data-mode", "pullrequests");
  await page.keyboard.press("Backspace");
  await expect(page.getByTestId("palette")).toHaveAttribute("data-mode", "commands");
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toBeFocused();

  await page.keyboard.type("142");
  await expect(page.getByTestId("palette")).toHaveAttribute("data-mode", "pullrequests");
  await expect(field(page)).toHaveValue("142");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("palette")).toHaveCount(0);
  await expect(page.getByTestId("pr-surface")).toBeVisible();
  await expect(threadPrompt(page)).not.toBeFocused();
  await expect(page.locator('[data-testid="shell-tab"][data-kind="pullrequest"][data-active="true"]')).toHaveCount(1);
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`screenshots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2 });
    test("the page empty, with a number, and cmd+k after a number", async ({ page }, info) => {
      const shots = process.env.SHOTS;
      test.skip(!shots || info.project.name !== "webkit", "SHOTS=<dir> with WebKit only");
      const dir = String(shots);
      await openShell(page);
      await page.keyboard.press("Meta+k");
      await page.keyboard.type("go to pull request");
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("palette")).toHaveAttribute("data-mode", "pullrequests");
      await expect(page.getByTestId("goto-row").first()).toBeVisible();
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${dir}/goto-pr-${scheme}.png` });
      await page.keyboard.type("14");
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${dir}/goto-pr-number-${scheme}.png` });
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("palette")).toHaveCount(0);
      await page.keyboard.press("Meta+k");
      await expect(field(page)).toBeFocused();
      await page.keyboard.type("13");
      await expect(page.getByTestId("goto-lead")).toBeVisible();
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${dir}/goto-pr-jump-${scheme}.png` });
    });
  });
}
