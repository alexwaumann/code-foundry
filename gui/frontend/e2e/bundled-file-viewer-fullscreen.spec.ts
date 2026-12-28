import { expect, test, type Page } from "@playwright/test";
import { CF, invokeAs, mockPost, openApp, resetMock, row, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * A plugin's page puts an element in full screen only when the user asks for it, as the bundled
 * file viewer's player does, and Escape always ends it, whatever the page does with the key. The
 * page is framed as the browser's stand-in for the window's page views frames it
 * (src/components/page/browserPageViews.ts); what the Mac's own full-screen window does with it
 * is a check by hand in the real window. Which pages may ask at all is NativePage.test.tsx's.
 */

const viewer = (page: Page) => page.frameLocator(SHOWN_PAGE);
const player = (page: Page) => viewer(page).locator(".player");
const inFullScreen = (page: Page) => viewer(page).locator("html").evaluate(() => document.fullscreenElement !== null);

/**
 * What the pages' own scripts got when they asked for full screen with no act of the user's in
 * them. They say it on the console: a read of a page by Playwright would itself count as an act.
 */
let asked: string[] = [];

test.beforeEach(async ({ page }) => {
  await resetMock();
  await mockPost("thread?state=idle"); // s-r1, in the project
  await nativePages(page);
  // In each page the app frames, not in the app: it asks once it is loaded and nobody has acted
  // in it for a while (transient activation, five seconds in WebKit).
  asked = [];
  page.on("console", (m) => { if (m.text().startsWith("cf-fullscreen: ")) asked.push(m.text().slice(15)); });
  await page.addInitScript(() => {
    if (window === window.top) return;
    const asks = setInterval(() => {
      if (document.readyState !== "complete" || navigator.userActivation.isActive) return;
      clearInterval(asks);
      document.documentElement.requestFullscreen().then(
        () => { console.log("cf-fullscreen: entered"); },
        (e: unknown) => { console.log(`cf-fullscreen: ${e instanceof Error ? e.message : "refused"}`); },
      );
    }, 50);
  });
  await openApp(page);
  await row(page, "s:s-r1").click();
  const { ok, message } = await invokeAs("s-r1", "file.open", { path: `${CF}/docs/media/clip.mp4` });
  expect(ok, message).toBe(true);
  await expect(player(page).locator(".clock").last()).toHaveText("0:03");
});

test("a page's script alone cannot take the screen; the user's click on the player's button does", async ({ page }) => {
  // WebKit's words: refused for want of the user's act, not for want of the frame's permission.
  // Playwright's reads as the page opened count as acts, whose five seconds the page waits out.
  await expect.poll(() => asked.length, { timeout: 10_000 }).toBeGreaterThan(0);
  for (const answer of asked) expect(answer).toMatch(/transient activation/);
  expect(await inFullScreen(page)).toBe(false);

  await player(page).getByRole("button", { name: "Full screen", exact: true }).click();
  await expect.poll(() => inFullScreen(page)).toBe(true);
  await expect(player(page).getByRole("button", { name: "Exit full screen" })).toBeVisible();
});

test("Escape leaves full screen even when the page takes every key", async ({ page }) => {
  await player(page).getByRole("button", { name: "Full screen", exact: true }).click();
  await expect.poll(() => inFullScreen(page)).toBe(true);
  await viewer(page).locator("html").evaluate(() => {
    addEventListener("keydown", (e) => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
  });

  await page.keyboard.press("Escape");
  await expect.poll(() => inFullScreen(page)).toBe(false);
  await expect(player(page).getByRole("button", { name: "Full screen", exact: true })).toBeVisible();
});

test("an app's chord pressed in the player in full screen ends it first, so that what it opens shows and has the keyboard", async ({ page }) => {
  await player(page).getByRole("button", { name: "Full screen", exact: true }).click();
  await expect.poll(() => inFullScreen(page)).toBe(true);

  await page.keyboard.press("Meta+k");
  await expect.poll(() => inFullScreen(page)).toBe(false);
  const palette = page.getByTestId("palette");
  await expect(palette).toBeVisible();
  await expect(palette.locator("input").first()).toBeFocused();
});

test("a tip on the bar in full screen shows over the player, where nothing from outside it does", async ({ page }) => {
  await player(page).getByRole("button", { name: "Full screen", exact: true }).click();
  await expect.poll(() => inFullScreen(page)).toBe(true);
  // Away first: the press on the button keeps its tip shut until the pointer leaves it.
  await player(page).locator(".stage").hover();
  await player(page).getByRole("button", { name: "Exit full screen" }).hover();

  const tip = viewer(page).locator("[data-slot=tooltip-content]");
  await expect(tip).toBeVisible();
  expect(await tip.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return el.closest(".player") !== null && hit !== null && el.contains(hit);
  })).toBe(true);
});
