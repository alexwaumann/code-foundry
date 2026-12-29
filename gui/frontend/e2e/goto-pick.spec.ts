import { expect, test, type Page } from "@playwright/test";
import { MOCK_TOKEN } from "../playwright.config";
import { mockUrl, openApp, resetMock } from "./fixtures";

/**
 * A pick (thread.goto, pr.goto and file.goto with pick), only what needs the whole app: the user's
 * terminal waits on the daemon while the window shows Go to Thread as a picker, and the row the
 * user picks there comes back to the terminal as the daemon's record. Who may pick, the answers
 * and the refusals are Go (internal/command/dialog_pick_test.go) and the mock's
 * (mock/appDialogs.test.ts); the page in pick mode is vitest (components/palette/GotoPick.test.tsx).
 *
 * SHOTS=<dir> also saves the three pickers in both schemes, one with a long caller name.
 */

const palette = (page: Page) => page.getByTestId("palette");
const chip = (page: Page) => page.getByTestId("goto-pick");

/** The CLI's call with --pick (InvokeCommandRequest.pick), from the user's own terminal. */
async function pickFromTerminal(name: string): Promise<{ ok: boolean; resultJson: string }> {
  const res = await fetch(`${mockUrl}/codefoundry.v1.CommandService/Invoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${MOCK_TOKEN}` },
    body: JSON.stringify({ name, args: {}, pick: true, context: { origin: "CALL_ORIGIN_CLI" } }),
  });
  const { resultJson = "" } = (await res.json()) as { resultJson?: string };
  return { ok: res.ok, resultJson };
}

test.beforeEach(async () => {
  await resetMock();
});

test("the terminal's pick: Go to Thread as a picker, and Enter answers the terminal with the thread", async ({ page }) => {
  await openApp(page);
  const call = pickFromTerminal("thread.goto");
  await expect(palette(page)).toHaveAttribute("data-mode", "threads");
  // The user's own terminal is named by nobody: the user started it.
  await expect(chip(page)).toHaveText("Pick a thread");
  const first = page.getByTestId("goto-row").first();
  const id = await first.getAttribute("data-key");
  await page.keyboard.type(" ");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  const out = await call;
  expect(out.ok).toBe(true);
  expect(JSON.parse(out.resultJson)).toMatchObject({ windows: 0, thread: { id } });
});

/** A caller's pick of `kind` in this window, as the daemon would start it (stores/gotoPick). */
async function showPick(page: Page, kind: string, caller: string, thread = ""): Promise<void> {
  const params = JSON.stringify({ caller, ...(thread && { thread }) });
  await page.evaluate(`__cfModule("/src/stores/gotoPick.ts").then((m) => m.pickForCaller(${JSON.stringify(kind)}, ${params}, { id: "shot", window: "shot" }))`);
  await expect(chip(page)).toBeVisible();
}

for (const scheme of ["dark", "light"] as const) {
  test.describe(`pick shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });

    test("the three pickers", async ({ page }) => {
      await openApp(page);
      // Without a pick, as before.
      await page.evaluate(`__cfModule("/src/stores/gotoThread.ts").then((m) => m.presentGotoThread())`);
      await expect(palette(page)).toHaveAttribute("data-mode", "threads");
      await page.waitForTimeout(300);
      await shot(page, "goto-thread");
      await page.keyboard.press("Escape");
      await showPick(page, "thread", 'Page "release-notes.html"');
      await page.waitForTimeout(300);
      await shot(page, "pick-thread");
      await page.keyboard.press("Escape");
      await showPick(page, "pull request", 'Page "release-notes.html"');
      await page.waitForTimeout(300);
      await shot(page, "pick-pull-request");
      await page.keyboard.press("Escape");
      // The window's own pick with sections and a reason, as the palette's Merge will have it
      // (the sections here are made up for the picture).
      await page.evaluate(`__cfModule("/src/stores/gotoPick.ts").then((m) => m.pickPullRequest({
        sections: { titles: ["Ready to merge", "Other pull requests"], of: (k) => (k.number % 3 === 0 ? "Ready to merge" : "Other pull requests") },
        reason: (k) => (k.number % 5 === 0 ? "checks are failing" : ""),
        onPick: () => {},
      }))`);
      await expect(chip(page)).toBeVisible();
      await page.waitForTimeout(300);
      await shot(page, "pick-pull-request-sections");
      await page.keyboard.press("Escape");
      await showPick(page, "file", 'Page "a quarterly report on the plugin ecosystem with far too long a name.html"', "s-1");
      await page.keyboard.type("read");
      await page.waitForTimeout(600);
      await shot(page, "pick-file-long-name");
      await chip(page).hover();
      await page.waitForTimeout(900);
      await shot(page, "pick-file-long-name-tooltip");
    });
  });
}
