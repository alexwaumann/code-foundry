import { expect, test, type Page } from "@playwright/test";
import { CF, invokeAs, mockPost, openApp, resetMock, row, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * SHOTS=<dir>: video and audio in the bundled file viewer's player, in both schemes. What they do
 * is in bundled-file-viewer-media.spec.ts.
 */
const FILES: Record<string, { plugin: string }> = {
  "clip.mp4": { plugin: ".controls" },
  "tone.m4a": { plugin: ".controls" },
  "broken.webm": { plugin: "[role=status]" },
};
const viewer = (page: Page) => page.frameLocator(SHOWN_PAGE);

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`media shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.skip(!process.env.SHOTS, "SHOTS=<dir>");
    const shot = (page: Page, name: string) => page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });

    test("the bundled file viewer", async ({ page }) => {
      await mockPost("thread?state=idle");
      await nativePages(page);
      await openApp(page);
      await row(page, "s:s-r1").click();
      for (const [name, { plugin }] of Object.entries(FILES)) {
        expect(await invokeAs("s-r1", "file.open", { path: `${CF}/docs/media/${name}` })).toMatchObject({ ok: true });
        await expect(viewer(page).locator("header strong")).toHaveText(name);
        await expect(viewer(page).locator(plugin).first()).toBeVisible();
        if (!name.endsWith(".webm")) await expect(viewer(page).locator(".clock").last()).not.toHaveText("--:--");
        await shot(page, `plugin-${name}`);
      }
    });

    test("the player in full screen, with a tip on its bar", async ({ page }) => {
      await mockPost("thread?state=idle");
      await nativePages(page);
      await openApp(page);
      await row(page, "s:s-r1").click();
      expect(await invokeAs("s-r1", "file.open", { path: `${CF}/docs/media/clip.mp4` })).toMatchObject({ ok: true });
      const player = viewer(page).locator(".player");
      await expect(player.locator(".clock").last()).toHaveText("0:03");
      await player.getByRole("button", { name: "Full screen", exact: true }).click();
      await expect(player.getByRole("button", { name: "Exit full screen" })).toBeVisible();
      await player.locator(".stage").hover();
      await player.getByRole("button", { name: "Exit full screen" }).hover();
      await expect(viewer(page).locator("[data-slot=tooltip-content]")).toBeVisible();
      await shot(page, "plugin-fullscreen-tip");
    });
  });
}
