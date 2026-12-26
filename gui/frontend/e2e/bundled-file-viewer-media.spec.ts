import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { UNPLAYABLE_WEBM } from "../mock/mediaPlayer";
import { invoked, openPluginPage, showFile, writeMedia } from "./pluginPage";

/**
 * The bundled file viewer's own player (plugins/bundled/file-viewer/src/kinds/media.tsx). Its
 * numbers, state and keys are in the plugin's own tests (test/media.test.ts).
 */
const dataUrl = (bytes: Uint8Array, mime: string) => `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
const fixture = (name: string) => Uint8Array.from(readFileSync(new URL(`../mock/media/${name}`, import.meta.url)));
const player = (page: Page) => page.locator(".player");
const details = (page: Page) => page.locator("header .details");
const clock = (page: Page) => page.locator("video, audio").evaluate((el: HTMLMediaElement) => el.currentTime);

test.beforeEach(async ({ page }) => {
  await openPluginPage(page, "plugins/bundled/file-viewer/ui/index.html", "github-dark");
  await writeMedia(page, "/r/clip.mp4", { media: "video", url: dataUrl(fixture("clip.mp4"), "video/mp4"), size: 2711 });
  await writeMedia(page, "/r/tone.m4a", { media: "audio", url: dataUrl(fixture("tone.m4a"), "audio/mp4"), size: 8381 });
  await writeMedia(page, "/r/broken.webm", { media: "video", url: dataUrl(UNPLAYABLE_WEBM, "video/webm"), size: UNPLAYABLE_WEBM.length });
});

test("a video plays under our own controls, its clock runs, and the scrubber seeks", async ({ page }) => {
  await showFile(page, { path: "/r/clip.mp4" });
  await expect(details(page)).toHaveText(/^0:03 · 160 × 90 · 3 KB · /);
  await expect(player(page).locator(".clock").last()).toHaveText("0:03");
  await player(page).getByRole("button", { name: "Play", exact: true }).click();
  await expect(player(page)).toHaveAttribute("data-playing", "true");
  await expect.poll(() => clock(page)).toBeGreaterThan(0.5);
  await player(page).getByRole("button", { name: "Pause", exact: true }).click();
  await expect(player(page)).not.toHaveAttribute("data-playing");
  // Three quarters along the scrubber is 3 s × 0.75.
  const bar = await player(page).locator(".scrubber").boundingBox();
  if (!bar) throw new Error("no scrubber");
  await page.mouse.click(bar.x + bar.width * 0.75, bar.y + bar.height / 2);
  await expect.poll(() => clock(page)).toBeGreaterThan(2);
  expect(await clock(page)).toBeLessThan(2.5);
  await expect(player(page).locator(".clock").first()).toHaveText("0:02");
});

test("the player's keys work while it has the keyboard; speed and mute are the same in the next file", async ({ page }) => {
  await showFile(page, { path: "/r/clip.mp4" });
  await expect(player(page).locator(".clock").last()).toHaveText("0:03");
  await player(page).locator(".stage").click();
  await expect(player(page)).toHaveAttribute("data-playing", "true");
  await expect(player(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(player(page)).not.toHaveAttribute("data-playing");
  await page.keyboard.press("m");
  await expect(player(page).getByRole("button", { name: "Unmute" })).toBeVisible();
  await player(page).getByRole("button", { name: "Playback speed 1×" }).click();
  await page.getByRole("menuitemradio", { name: "1.5×" }).click();
  await expect(player(page).getByRole("button", { name: "Playback speed 1.5×" })).toBeVisible();

  await showFile(page, { path: "/r/tone.m4a" });
  await expect(details(page)).toHaveText(/^0:02 · 8 KB · /);
  await expect(player(page).getByRole("button", { name: "Playback speed 1.5×" })).toBeVisible();
  await expect(player(page).getByRole("button", { name: "Unmute" })).toBeVisible();
  expect(await page.locator("audio").evaluate((el: HTMLMediaElement) => [el.playbackRate, el.muted])).toEqual([1.5, true]);
});

test("audio plays to its end", async ({ page }) => {
  await showFile(page, { path: "/r/tone.m4a" });
  await expect(player(page).locator(".tile")).toBeVisible();
  await player(page).getByRole("button", { name: "Play", exact: true }).click();
  await expect(player(page).locator(".clock").first()).toHaveText("0:02");
  await expect(player(page)).not.toHaveAttribute("data-playing");
});

test("a file WebKit cannot decode says so, with Show in Finder, and no controls", async ({ page }) => {
  await showFile(page, { path: "/r/broken.webm" });
  const state = page.getByRole("status");
  await expect(state).toContainText("This video format cannot be played here");
  await expect(player(page).locator(".controls")).toHaveCount(0);
  await state.getByRole("button", { name: "Show in Finder" }).click();
  await expect.poll(() => invoked(page)).toContainEqual(["file.open-in", { path: "/r/broken.webm", app: "com.apple.finder" }]);
});
