import { expect, test } from "@playwright/test";
import { leaveSidebar, mockPost, openApp, resetMock, row } from "./fixtures";

/**
 * Learn from corrections (docs/notes/dictation-corrections.md): screenshots only. SHOTS=<dir> saves
 * the toast after a send that taught a word, and the Vocabulary and Learn from corrections rows, in
 * both schemes (WebKit, 1280x800 at 2x). What they do: dictation.spec.ts and the unit tests it names.
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`dictation learning shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("the toast and the settings rows", async ({ page }) => {
      const dir = String(process.env.SHOTS);
      await mockPost("dictation?state=ready");
      await mockPost(`dictation/vocabulary?term=${encodeURIComponent("kubectl|cube cuttle,kube control")}&term=Wails`);
      await mockPost(`dictation/script?phrases=${encodeURIComponent("Ask Kovalchik about it.")}&gap=100`);
      await openApp(page);
      await row(page, "s:s-3").click();
      const card = page.getByTestId("thread-composer");
      await leaveSidebar(page, card);
      const input = card.getByTestId("composer-input");
      await input.click();
      await card.getByTestId("dictation-mic").click();
      await expect(input).toHaveText("Ask Kovalchik about it.");
      await card.getByTestId("dictation-pill").click();
      await page.keyboard.press("Meta+ArrowLeft");
      await page.keyboard.press("Alt+ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Alt+Shift+ArrowRight");
      await page.keyboard.type("Kowalczyk");
      await page.keyboard.press("Enter");
      const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Learned" });
      await expect(toast).toBeVisible();
      await toast.hover();
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${dir}/learned-toast-${scheme}.png` });

      await page.mouse.move(640, 300);
      await page.keyboard.press("Meta+Comma");
      await page.getByRole("searchbox", { name: "Search settings" }).fill("whisper");
      await page.getByTestId("settings-section-hit").click();
      await page.locator('[data-setting="dictation.project_names"]').scrollIntoViewIfNeeded();
      await page.locator('[data-setting="dictation.learn_corrections"]').scrollIntoViewIfNeeded();
      await expect(page.getByTestId("dictation-vocabulary")).toContainText("Learned");
      await expect(toast).toHaveCount(0, { timeout: 10_000 });
      await page.screenshot({ path: `${dir}/learn-from-corrections-${scheme}.png` });
    });
  });
}
