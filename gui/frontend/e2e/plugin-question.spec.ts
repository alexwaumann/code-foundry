import { expect, test, type Page } from "@playwright/test";
import { commandsListed, openApp, resetMock } from "./fixtures";

/**
 * A plugin's question (dialog.show) from ⌘K: Hello's Ask How to Greet asks with three buttons, the
 * last the main one, and its toast says which the user pressed. SHOTS=<dir> also saves the question
 * in both schemes. The dialog's keys, its answer and its turn behind other dialogs:
 * src/stores/pluginQuestion.test.ts and src/stores/confirm.test.ts.
 */

test.beforeEach(async () => {
  await resetMock();
});

async function ask(page: Page) {
  await openApp(page);
  await commandsListed(page);
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("Ask How to Greet");
  await page.getByTestId("palette").locator('[data-command="plugin.hello.ask"]').click();
  const dialog = page.getByRole("dialog", { name: "How should Hello greet you?" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("Hello's question from the palette: three buttons and Cancel, and the toast says which was pressed", async ({ page }) => {
  const dialog = await ask(page);
  await expect(dialog).toContainText("Pick one, and the command says which you pressed.");
  await expect(dialog.getByRole("button")).toHaveText(["Cancel", "Wave", "Nod", "Hug"]);
  await dialog.getByRole("button", { name: "Nod" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "You pressed Nod" })).toBeVisible();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`plugin question shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    test("the question and its answer", async ({ page }) => {
      const dir = String(process.env.SHOTS);
      const dialog = await ask(page);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${dir}/hello-question-${scheme}.png` });
      await dialog.getByRole("button", { name: "Hug" }).click();
      const toast = page.locator("[data-sonner-toast]").filter({ hasText: "You pressed Hug" });
      await expect(toast).toBeVisible();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${dir}/hello-question-answer-${scheme}.png` });
    });
  });
}
