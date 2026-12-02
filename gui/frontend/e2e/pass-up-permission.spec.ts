import { expect, test, type Page } from "@playwright/test";
import { infoCardOff, mockPost, openApp, resetMock } from "./fixtures";
import { openRowThread } from "./shell-threads";

/**
 * A worker's permission prompt passed up to the user (docs/notes/pass-up-permission.md). What each
 * piece shows and which verb each choice runs are vitest's (PendingPrompt, NeedsCard, lib/passUp,
 * lib/wake, mock/passUp); nothing here needs a browser beyond what pass-up.spec.ts and
 * shell-needs.spec.ts cover, so this only saves the PR's screenshots with SHOTS=<dir>, dark and
 * light. Before: the worker waits on a prompt its lead could not answer, and nothing in the lead
 * says so (the worker card's "needs" state). After: the app passed it up, so the lead is in Needs
 * you (row, hover card) with the prompt docked in its pane; then answered.
 */

const shots = process.env.SHOTS;

test.beforeEach(async () => {
  await resetMock();
  await infoCardOff();
});

const rowOf = (page: Page, id: string) => page.locator(`[data-row-key="s:${id}"]`);

async function shot(page: Page, name: string, clip?: { x: number; y: number; width: number; height: number }): Promise<void> {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  await page.screenshot({ path: `${shots ?? ""}/${name}.png`, ...(clip ? { clip } : {}) });
}

for (const scheme of ["dark", "light"] as const) {
  test(`pass-up permission screenshots (${scheme})`, async ({ page }, info) => {
    test.skip(!shots || info.project.name !== "webkit", "SHOTS=<dir> with WebKit only");
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1280, height: 860 });

    // Before: W3 waits on `rm -rf dist`; the lead is not in Needs you and its pane has nothing to answer.
    await mockPost("workers?state=needs");
    await openApp(page);
    const lead = rowOf(page, "s-wl-lead");
    await expect(lead).not.toHaveAttribute("data-section", "needs");
    await openRowThread(page, "s-wl-lead");
    await expect(page.getByTestId("thread-permission")).toHaveCount(0);
    await page.mouse.move(1270, 850);
    await shot(page, `pass-up-permission-before-${scheme}`);

    // After: the app passed it up; the lead's row and its card.
    await resetMock();
    await infoCardOff();
    await mockPost("workers?state=passup-permission");
    await openApp(page);
    await expect(lead).toHaveAttribute("data-section", "needs");
    await expect(lead.getByTestId("needs-line")).toContainText("From Code block header:");
    await lead.getByTestId("thread-name").hover();
    await expect(page.getByTestId("needs-card-passed-up")).toBeVisible();
    await shot(page, `pass-up-permission-row-card-${scheme}`, { x: 0, y: 0, width: 800, height: 520 });
    await page.mouse.move(1270, 850);
    await expect(page.getByTestId("needs-card")).toHaveCount(0);

    // The lead's pane: the prompt docked above its composer.
    await openRowThread(page, "s-wl-lead");
    await expect(page.getByTestId("thread-permission-passed-up")).toBeVisible();
    await page.mouse.move(1270, 850);
    await shot(page, `pass-up-permission-pane-${scheme}`);

    // Allowed: the lead leaves Needs you, and the wake that tells it adds nothing under the card.
    await page.getByTestId("thread-permission-allow").click();
    await expect(lead).not.toHaveAttribute("data-section", "needs");
    await expect(page.getByTestId("thread-permission")).toHaveCount(0);
    await page.mouse.move(1270, 850);
    await shot(page, `pass-up-permission-after-${scheme}`);
  });
}
