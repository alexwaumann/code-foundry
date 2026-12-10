import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock, row } from "./fixtures";

/**
 * A thread's setup in its timeline (docs/notes/instant-threads-3-gui.md), scripted through
 * POST /__mock/thread/setup: what only a browser shows, that the rows sit between the
 * message and the turn and nothing above them moves, and that the fold line keeps its place
 * as it opens. Labels, order, the 300ms rule and the fold's contents are vitest's
 * (lib/threadSetup.test.ts, components/thread/SetupRow.test.tsx).
 */

const THREAD = "s-3";

const setup = (state: string, id = THREAD) => mockPost(`thread/setup?id=${id}&state=${state}`);
const bubble = (page: Page) => page.locator('[data-row-type="user"]').first();
const top = async (l: Locator) => (await l.boundingBox())?.y ?? Number.NaN;
const bottom = async (l: Locator) => {
  const b = await l.boundingBox();
  // The list lays rows out on whole pixels, under a row's fractional height.
  return b ? Math.floor(b.y + b.height) : Number.NaN;
};

test.beforeEach(async ({ page }) => {
  await resetMock();
  await openApp(page);
});

test("the rows arrive under the message without moving it, and the turn's header arrives below the fold", async ({ page }) => {
  await setup("fresh");
  await row(page, `s:${THREAD}`).click();
  await expect(bubble(page)).toBeVisible();
  const at = await top(bubble(page));

  const live = page.getByTestId("thread-setup-live");
  await expect(live).toBeVisible();
  expect(await top(live)).toBeGreaterThanOrEqual(await bottom(bubble(page)));
  expect(await top(bubble(page))).toBe(at);

  await setup("running");
  const rows = page.getByTestId("thread-setup-line");
  await expect(rows).toHaveCount(4);
  expect(await top(rows.first())).toBeGreaterThanOrEqual(await bottom(live));

  await setup("done");
  const fold = page.getByTestId("thread-setup-fold");
  await expect(fold).toBeVisible();
  const working = page.getByTestId("thread-working");
  await expect(working).toBeVisible();
  expect(await top(fold)).toBeGreaterThanOrEqual(await bottom(bubble(page)));
  expect(await top(working)).toBeGreaterThanOrEqual(await bottom(fold));
  expect(await top(bubble(page))).toBe(at);
});

test("the fold line keeps its place on screen as it opens and closes, in a list that scrolls", async ({ page }) => {
  // Short enough that the list scrolls under the window shell's top bar and tab strip.
  await page.setViewportSize({ width: 1000, height: 400 });
  await setup("done");
  await row(page, `s:${THREAD}`).click();
  const fold = page.getByTestId("thread-setup-fold");
  await expect(fold).toBeVisible();
  const at = await top(fold);

  await fold.click();
  await expect(page.getByTestId("thread-setup-line")).toHaveCount(4);
  expect(await top(fold)).toBe(at);
  expect(await page.getByTestId("thread-timeline").evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  await fold.click();
  await expect(page.getByTestId("thread-setup-line")).toHaveCount(0);
  expect(await top(fold)).toBe(at);
});
