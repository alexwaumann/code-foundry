import { expect, test, type Page } from "@playwright/test";
import { CF, invokeAs, mockPost, openApp, originalFileViews, resetMock, row, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * SHOTS=<dir>: video and audio in the app's own File tab and in the bundled file viewer's player,
 * side by side, in both schemes. What they do is in bundled-file-viewer-media.spec.ts.
 */
const FILES: Record<string, { original: string; plugin: string }> = {
  "clip.mp4": { original: "[data-testid=media-controls]", plugin: ".controls" },
  "tone.m4a": { original: "[data-testid=media-controls]", plugin: ".controls" },
  "broken.webm": { original: "[data-testid=file-media-unplayable]", plugin: "[role=status]" },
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

    test("the original", async ({ page }) => {
      await originalFileViews();
      await mockPost("thread?state=idle"); // s-r1, in the project
      await openApp(page);
      await row(page, "s:s-r1").click();
      for (const [name, { original }] of Object.entries(FILES)) {
        expect(await invokeAs("s-r1", "file.open", { path: `${CF}/docs/media/${name}` })).toMatchObject({ ok: true });
        const tab = page.getByTestId("file-tab");
        await expect(tab).toHaveAttribute("data-path", `${CF}/docs/media/${name}`);
        await expect(tab.locator(original).first()).toBeVisible();
        // Its length is known once the metadata is in.
        if (!name.endsWith(".webm")) await expect(tab.getByTestId("media-duration")).not.toHaveText("--:--");
        await shot(page, `original-${name}`);
      }
    });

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
