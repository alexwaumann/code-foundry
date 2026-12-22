import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

/**
 * The one Ember and its leaps (docs/notes/ember-flame.md), frame by frame as WebKit draws
 * them. Where it goes and when, for every state of the window: components/ember/place's
 * unit tests.
 */

interface Frame { flames: { size: string; x: number; y: number; w: number }[]; coals: boolean }

/** Note every flame on the page in every frame, from now until `frames` reads them. */
async function record(page: Page) {
  await page.evaluate(() => {
    const seen: Frame[] = [];
    Object.assign(window, { seen });
    const note = () => {
      seen.push({
        flames: Array.from(document.querySelectorAll<HTMLElement>("[data-testid=ember-flame]"), (el) => {
          const box = el.getBoundingClientRect();
          return { size: el.dataset.size ?? "", x: box.x + box.width / 2, y: box.bottom, w: box.width };
        }),
        coals: document.querySelector("[data-place=row] [data-lit]") !== null,
      });
      requestAnimationFrame(note);
    };
    requestAnimationFrame(note);
  });
}
const frames = (page: Page) => page.evaluate(() => (window as unknown as { seen: Frame[] }).seen);
/** The places it was in, in order. */
const course = (seen: Frame[]) => seen.map((f) => f.flames.map((s) => s.size).join("+") || "none").filter((s, i, all) => s !== all[i - 1]);
const flat = (seen: Frame[]) => seen.flatMap((f) => f.flames);

const row = (page: Page) => page.getByTestId("sidebar-ember");
const inRow = (page: Page) => row(page).getByTestId("ember-flame");
const inHeader = (page: Page) => page.getByTestId("ember-title").getByTestId("ember-flame");
const openThread = (page: Page) =>
  page.evaluate(`__cfModule("/src/stores/ui.ts").then(m => { m.useUiStore.getState().select({ kind: "thread", id: "s-1" }) })`);

test.beforeEach(async () => { await resetMock(); });

test("Ember leaps from its row into the chat's header and hops back, one flame in every frame, with Reduce Motion on", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockPost("ember?enabled=true");
  await openApp(page);
  await expect(inRow(page)).toBeVisible();
  await record(page);
  await row(page).click();
  await expect(inHeader(page)).toBeVisible();
  await expect(row(page).locator("[data-lit]")).toBeVisible();
  await expect(row(page).getByTestId("ember-row-status")).toHaveText("Working");
  await openThread(page);
  await expect(inRow(page)).toBeVisible();
  const seen = await frames(page);
  expect(course(seen)).toEqual(["row", "air", "pane", "air", "row"]);
  // It leaves and lands to the pixel, and grows on the way.
  const path = flat(seen);
  const leaves = path.findIndex((s) => s.size === "air");
  const lands = path.findIndex((s) => s.size === "pane");
  expect(path[leaves]?.x).toBeCloseTo(path[leaves - 1]?.x ?? 0, 0);
  expect(path[leaves]?.y).toBeCloseTo(path[leaves - 1]?.y ?? 0, 0);
  expect(path[lands]?.w).toBe(56);
  expect(path.slice(leaves, lands).every((s, i, all) => s.w >= (all[i - 1]?.w ?? 0) - .1)).toBe(true);
  expect(seen.filter((f) => f.flames[0]?.size === "pane").every((f) => f.coals)).toBe(true);
});

test("switching back in mid-flight turns Ember round where it is", async ({ page }) => {
  await mockPost("ember?enabled=true");
  await openApp(page);
  await expect(inRow(page)).toBeVisible();
  await record(page);
  await row(page).click();
  // Out over the panes, on its way.
  await page.waitForFunction(() => {
    const el = document.querySelector("[data-testid=ember-air] [data-testid=ember-flame]");
    return el !== null && el.getBoundingClientRect().x > 280;
  });
  await openThread(page);
  await expect(inRow(page)).toBeVisible();
  const seen = await frames(page);
  expect(course(seen)).toEqual(["row", "air", "row"]);
  const xs = flat(seen).map((s) => s.x);
  const far = Math.max(...xs);
  const at = xs.indexOf(far);
  // It slows down before the turn and picks up after it: no frame there covers much ground.
  for (const [from, to] of [[at - 1, at], [at, at + 1]] as const) expect(Math.abs((xs[to] ?? 0) - (xs[from] ?? 0))).toBeLessThan(30);
  expect(xs.at(-1)).toBeCloseTo(xs[0] ?? 0, 0);
});

test("the first message sends Ember from the composer up to the header", async ({ page }) => {
  await mockPost("ember?enabled=true&empty=true");
  await openApp(page);
  await row(page).click();
  const perched = page.getByTestId("ember-empty").getByTestId("ember-flame");
  await expect(perched).toBeVisible();
  await page.getByTestId("ember-pane").getByTestId("composer-input").click();
  await page.keyboard.type("Draft the release notes.");
  await record(page);
  await page.keyboard.press("Enter");
  await expect(inHeader(page)).toBeVisible();
  const seen = await frames(page);
  expect(course(seen)).toEqual(["hero", "air", "pane"]);
  const path = flat(seen);
  const leaves = path.findIndex((s) => s.size === "air");
  // From the edge of the composer, which shrinks a little as the message leaves it.
  expect(Math.abs((path[leaves]?.y ?? 0) - (path[leaves - 1]?.y ?? 0))).toBeLessThan(20);
  expect((path[leaves]?.y ?? 0) - (path.at(-1)?.y ?? 0)).toBeGreaterThan(200);
});
