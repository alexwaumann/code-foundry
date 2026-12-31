import { expect, test } from "@playwright/test";
import { openApp, resetMock, row, threadPrompt } from "./fixtures";

// Where the keyboard goes when a dialog with no trigger closes: the frame hands it back
// (components/ui/dialog.tsx, shell/keyboardReturn.ts). The other cases (a menu's item, the
// palette's row, a dialog over a dialog, a trigger) are unit tests: src/components/ui/dialog.test.tsx.

test.beforeEach(async () => {
  await resetMock();
});

test("a dialog that its chord opened gives the prompt the keyboard back on Escape, and typing goes on there", async ({ page }) => {
  await openApp(page);
  await row(page, "s:s-1").click();
  const prompt = threadPrompt(page);
  await prompt.click();
  await page.keyboard.type("hello");
  // Help (cmd+/) opens from a store, with no trigger to hand the keyboard back to.
  await page.keyboard.press("Meta+Slash");
  const help = page.getByTestId("help-overlay");
  await expect(help).toBeVisible();
  await expect(prompt).not.toBeFocused();
  // No wait after Escape: the keys typed while the dialog fades out land in the prompt too.
  await page.keyboard.press("Escape");
  await page.keyboard.type(" world");
  await expect(prompt).toHaveText("hello world");
  await expect(prompt).toBeFocused();
  await expect(help).toHaveCount(0);
});
