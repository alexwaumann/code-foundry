import { expect, test } from "@playwright/test";
import { CF, invokeAs, openApp, placeInPane, resetMock, row, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";
import { paneWith, threadTabOpen } from "./shell-surfaces";

/**
 * A Gallery tab that the built-in file viewer draws, for what only the whole app shows: the
 * original GalleryTab one switch away in the tab menu, with the whole tab. What either draws is
 * gallery.spec.ts's (the original) and the plugin's own tests (the built-in).
 */

const whole = { above: 0, below: 0 };

test.beforeEach(async () => { await resetMock(); });

test("the original that the tab menu switches to has the whole tab, and the built-in after the switch back", async ({ page }) => {
  await nativePages(page);
  await openApp(page);
  await row(page, "s:s-1").click();
  await threadTabOpen("s-1");
  const images = [1, 2, 3].map((n) => ({ path: `${CF}/docs/shots/shot-${String(n)}.png`, caption: `Shot ${String(n)}` }));
  expect((await invokeAs("s-1", "file.open", { title: "Shots", images: JSON.stringify(images) })).ok).toBe(true);
  const pane = paneWith(page, "gallery");
  await expect(page.locator(SHOWN_PAGE)).toBeVisible();
  const switchTo = async (name: string) => {
    await pane.locator('[data-testid="shell-tab"][data-kind="gallery"]').click({ button: "right" });
    await page.getByTestId("shell-tab-menu").getByRole("menuitem", { name }).click();
  };

  await switchTo("Switch to Original");
  const original = pane.getByTestId("gallery-count").or(pane.getByTestId("gallery-grid"));
  await expect(pane.getByTestId("gallery-count")).toHaveText("3 images");
  await expect.poll(() => placeInPane(original)).toEqual(whole);

  await switchTo("Switch to Built-in");
  await expect(original).toHaveCount(0);
  await expect(page.locator(SHOWN_PAGE)).toBeVisible();
  await expect.poll(() => placeInPane(pane.getByTestId("plugin-surface"))).toEqual(whole);
});
