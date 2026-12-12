import { expect, test } from "@playwright/test";
import { openApp, resetMock } from "./fixtures";
import { openHeaderMenu, openRowThread } from "./shell-threads";

test("the thread dropdown fades in place and skips both fades under Reduce Motion", async ({ page }) => {
  await resetMock();
  await openApp(page);
  await openRowThread(page, "s-3");
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    await page.emulateMedia({ reducedMotion });
    const menu = await openHeaderMenu(page);
    const timing = await menu.evaluate((el) => {
      const style = getComputedStyle(el);
      return { name: style.animationName, duration: style.animationDuration, transform: style.transform };
    });
    expect(timing).toEqual(reducedMotion === "reduce"
      ? { name: "none", duration: "0s", transform: "none" }
      : { name: "cf-menu-in", duration: "0.1s", transform: "none" });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(page.getByTestId("thread-header-menu-trigger").first()).toBeFocused();
  }
});
