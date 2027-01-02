import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock, row } from "./fixtures";

/**
 * What a thread changed on its own, under its reply. The mock's scripted thread in its "changes"
 * state (mock/thread.ts, mock/undoLines.ts) renamed a workspace, took a project out of it from a
 * page, and removed another, each with the user's Undo; "changes-many" made seven, among them a
 * pin and a snooze of another thread. What each line says in each state, the fold, Undo all's
 * order: src/components/thread/ChangesRow.test.tsx.
 * SHOTS=<dir> saves the pictures, in both schemes (WebKit, 2x).
 */

test.beforeEach(async () => {
  await resetMock();
});

const lines = (page: Page) => page.getByTestId("thread-change");

async function open(page: Page, state: "changes" | "changes-many") {
  await mockPost(`thread?state=${state}`);
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(page.getByTestId("thread-changes")).toBeVisible();
}

test("Undo turns into Undone in the same place, and the line keeps its height", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 760 });
  await open(page, "changes");
  const first = lines(page).first();
  const button = first.getByTestId("thread-change-undo");
  await expect(button).toBeEnabled();
  const before = await first.boundingBox();
  const slot = await button.boundingBox();
  await button.click();
  await expect(first).toHaveAttribute("data-state", "undone");
  const after = await first.boundingBox();
  const undone = await first.locator(".tm").boundingBox();
  expect(after?.height).toBe(before?.height);
  expect(after?.y).toBe(before?.y);
  // "Undone" ends where the button's text ended (its padding is the button's own).
  expect(Math.abs((undone?.x ?? 0) + (undone?.width ?? 0) - ((slot?.x ?? 0) + (slot?.width ?? 0) - 8))).toBeLessThanOrEqual(1);
});

test("in a narrow pane the side text steps aside whole, and the line's tooltip says it", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 760 });
  await open(page, "changes");
  const second = lines(page).nth(1);
  await expect(second.getByTestId("thread-change-side")).toHaveJSProperty("clientWidth", 0);
  await second.locator(".tx").hover();
  await expect(page.locator('[data-slot="tooltip-content"]')).toContainText("from the page Project tidy-up");
  await page.setViewportSize({ width: 1180, height: 760 });
  await expect(second.getByTestId("thread-change-side")).toBeVisible();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`thread changes shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1180, height: 760 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    const shot = async (page: Page, name: string) => {
      await page.mouse.move(2, 2);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });
    };

    test("three changes: now, after one Undo, narrow, compact", async ({ page }) => {
      await open(page, "changes");
      await shot(page, "changes-now");
      await lines(page).first().getByTestId("thread-change-undo").click();
      await expect(lines(page).first()).toHaveAttribute("data-state", "undone");
      await shot(page, "changes-after-undo");
      await mockPost("settings/external?appearance.density=compact");
      await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
      await shot(page, "changes-compact");
      await mockPost("settings/external?appearance.density=");
      await page.setViewportSize({ width: 640, height: 760 });
      await shot(page, "changes-narrow");
    });

    test("seven changes: folded, then open", async ({ page }) => {
      await open(page, "changes-many");
      await shot(page, "changes-many");
      await page.getByTestId("thread-changes-fold").click();
      await expect(lines(page)).toHaveCount(7);
      await shot(page, "changes-many-open");
    });
  });
}
