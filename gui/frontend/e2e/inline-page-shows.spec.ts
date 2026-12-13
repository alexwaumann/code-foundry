import { expect, test, type Locator, type Page } from "@playwright/test";
import { MOCK_TOKEN } from "../playwright.config";
import { mockPost, mockUrl, openApp, resetMock, row } from "./fixtures";

test.beforeEach(async () => {
  await resetMock();
});

const timeline = (page: Page) => page.getByTestId("thread-timeline");
const links = (page: Page) => page.getByTestId("thread-html-row");
async function openRepeat(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1300, height: 900 });
  await mockPost("thread?state=html-repeat");
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(page.getByTestId("thread-pane")).toBeVisible();
  await expect(links(page)).toHaveCount(3);
}

/** Whether an element is wholly inside the timeline's viewport, clear of the composer floating over its bottom. */
async function inView(page: Page, el: Locator): Promise<boolean> {
  const box = await el.boundingBox();
  const view = await timeline(page).boundingBox();
  const dock = await page.getByTestId("thread-pane").locator(".dock").boundingBox();
  if (!box || !view || !dock) return false;
  return box.y >= view.y - 1 && box.y + box.height <= Math.min(view.y + view.height, dock.y) + 1;
}

/**
 * Scrolls the timeline to its start as the reader does (a wheel: a scroll with no input snaps
 * back while pinned). Wheeled until it is there: the rows on the way are measured as they
 * render, taller than their estimates, so one wheel can land short of the start.
 */
async function toStart(page: Page): Promise<void> {
  const view = await timeline(page).boundingBox();
  if (view) await page.mouse.move(view.x + view.width / 2, view.y + 60);
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, -20000);
      return timeline(page).evaluate((el) => el.scrollTop);
    })
    .toBe(0);
}

/** ThreadService.ShowHtml on the mock, as `code-foundry view.inline --again` calls it: always a new card. */
async function showHtml(path: string): Promise<void> {
  const res = await fetch(`${mockUrl}/codefoundry.v1.ThreadService/ShowHtml`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${MOCK_TOKEN}` },
    body: JSON.stringify({ threadId: "s-r1", path, title: "", again: true }),
  });
  expect(res.ok).toBe(true);
}

test("repeat shows are Page cards that each open the current file", async ({ page }) => {
  await openRepeat(page);
  await toStart(page);
  const first = links(page).first();
  await expect(first).toContainText("hello.html");
  expect((await first.boundingBox())?.height).toBe((await links(page).last().boundingBox())?.height);
  await expect(links(page).last()).toContainText("Hello, third show");
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(page.frameLocator('[data-testid="thread-html-lightbox-frame"]').locator("#hello")).toHaveText("Hello");
  await page.getByTestId("thread-html-close").click();
  await expect(first).toBeFocused();
});

test("another show follows the bottom or preserves the reader's place", async ({ page }) => {
  await openRepeat(page);
  await showHtml("/Users/dev/src/code-foundry/docs/hello.html");
  await expect(links(page)).toHaveCount(4);
  await expect.poll(() => inView(page, links(page).last())).toBe(true);
  // Scrolled up to the start: another show changes nothing on screen.
  await toStart(page);
  await expect(timeline(page)).not.toHaveAttribute("data-at-bottom", "true");
  const first = links(page).first();
  await expect(first).toBeVisible();
  const before = (await first.boundingBox())?.y ?? 0;
  await showHtml("/Users/dev/src/code-foundry/docs/hello.html");
  await expect(links(page)).toHaveCount(5);
  await page.waitForTimeout(300);
  expect(Math.abs(((await first.boundingBox())?.y ?? 0) - before)).toBeLessThan(2);
  await expect(timeline(page)).not.toHaveAttribute("data-at-bottom", "true");
});
