import { expect, test, type Page } from "@playwright/test";
import { infoCardOff, mockPost, openApp, resetMock, row } from "./fixtures";

// A user message's Copy, only what needs a browser: the CSS that shows it while the bubble or
// its line is hovered or it has the keyboard, and that showing it moves nothing. What it
// copies, where it sits and which messages get it: vitest
// (src/components/thread/UserBubbleCopy.test.tsx). Over the mock's s-r1 "Fix stale PR badge".

test.beforeEach(async () => {
  await resetMock();
  // Written for a conversation with no card beside it (layout.thread_info is on by default).
  await infoCardOff();
});

const pane = (page: Page) => page.getByTestId("thread-pane");
const timeline = (page: Page) => pane(page).getByTestId("thread-timeline");

async function openThread(page: Page, state: "idle" | "streaming"): Promise<void> {
  await mockPost(`thread?state=${state}`);
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(timeline(page).locator("[data-row-type]").first()).toBeVisible();
}

/** Every mounted timeline row's box. */
const boxes = (page: Page) => timeline(page).locator("[data-index]").evaluateAll((rows) => rows.map((r) => [r.getAttribute("data-index"), ...Object.values(r.getBoundingClientRect().toJSON() as Record<string, number>).map(Math.round)].join(" ")));

test("hovering a message's bubble or line shows its Copy, and nothing moves", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openThread(page, "idle");
  const msg = pane(page).getByTestId("thread-user").last();
  const copy = msg.getByTestId("thread-copy-prompt");
  const when = msg.locator(".when");
  await page.mouse.move(0, 0);
  await expect(copy).toHaveCSS("opacity", "0");
  // No fade: an agreed rule for this pane's hover controls.
  await expect(copy).toHaveCSS("transition-duration", "0s");
  // The reply's two paths turn into chips once the daemon confirms the files (PathChip), and a
  // chip's line is half a pixel taller: measured before that, the rows would move on their own.
  await expect(timeline(page).getByTestId("path-chip")).toHaveCount(2);
  const before = await boxes(page);
  const at = await when.boundingBox();
  await msg.locator(".bubble").hover();
  await expect(copy).toHaveCSS("opacity", "1");
  expect(await boxes(page)).toEqual(before);
  expect(await when.boundingBox()).toEqual(at);
  // From the bubble down to Copy, the pointer never leaves both.
  const b = await msg.locator(".bubble").boundingBox();
  const c = await copy.boundingBox();
  if (!b || !c) throw new Error("no box");
  await page.mouse.move(c.x + c.width / 2, b.y + b.height + 2);
  await expect(copy).toHaveCSS("opacity", "1");
  // The empty width beside the bubble is not the message.
  await page.mouse.move(b.x - 40, b.y + b.height / 2);
  await expect(copy).toHaveCSS("opacity", "0");
  expect(await boxes(page)).toEqual(before);
});

test("Copy shows while it has the keyboard focus", async ({ page }) => {
  await openThread(page, "idle");
  const copy = pane(page).getByTestId("thread-user").last().getByTestId("thread-copy-prompt");
  await page.mouse.move(0, 0);
  await expect(copy).toHaveCSS("opacity", "0");
  // Reached with the keyboard (a programmatic focus after a click is not :focus-visible);
  // WebKit's Tab skips buttons unless full keyboard access is on: Alt+Tab.
  await copy.focus();
  await page.keyboard.press("Alt+Shift+Tab");
  await expect(copy).not.toBeFocused();
  await expect(copy).toHaveCSS("opacity", "0");
  await page.keyboard.press("Alt+Tab");
  await expect(copy).toBeFocused();
  await expect(copy).toHaveCSS("opacity", "1");
});
