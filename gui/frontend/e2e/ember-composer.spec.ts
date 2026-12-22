import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

/**
 * Ember at the composer (docs/notes/ember-flame.md), frame by frame as WebKit draws it. When it
 * comes and goes, what it eats and every way to interrupt it: components/ember/place's unit tests.
 */

interface Frame { flames: { size: string; x: number; y: number; w: number }[]; coals: boolean; morsels: number; sparks: string[] }

/** Note every flame, morsel and spark in every frame, from now until `frames` reads them. */
async function record(page: Page) {
  await page.evaluate(() => {
    const seen: Frame[] = [];
    Object.assign(window, { seen });
    const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid=${id}]`));
    const note = () => {
      seen.push({
        flames: all("ember-flame").map((el) => {
          const box = el.getBoundingClientRect();
          return { size: el.dataset.size ?? "", x: box.x + box.width / 2, y: box.bottom, w: box.width };
        }),
        coals: document.querySelector("[data-testid=ember-title] [data-lit]") !== null,
        morsels: all("ember-morsel").length,
        sparks: all("ember-spark").map((el) => el.dataset.thread ?? ""),
      });
      requestAnimationFrame(note);
    };
    requestAnimationFrame(note);
  });
}
const frames = (page: Page) => page.evaluate(() => (window as unknown as { seen: Frame[] }).seen);
/** The places it was in, in order. */
const course = (seen: Frame[]) => seen.map((f) => f.flames.map((s) => s.size).join("+") || "none").filter((s, i, all) => s !== all[i - 1]);
/** How far it is from each place it leaves in its first frame in the air. */
const departures = (seen: Frame[]) => {
  const path = seen.flatMap((f) => f.flames);
  return path.flatMap((s, i) => {
    const before = path[i - 1];
    return before && before.size !== "air" && s.size === "air" ? [Math.round(Math.hypot(s.x - before.x, s.y - before.y))] : [];
  });
};

const inHeader = (page: Page) => page.getByTestId("ember-title").getByTestId("ember-flame");
const onComposer = (page: Page) => page.locator("[data-place=composer]").getByTestId("ember-flame");

async function openChat(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockPost("ember?enabled=true");
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  await expect(inHeader(page)).toBeVisible();
  await expect(page.getByTestId("ember-spark")).toHaveCount(4);
  await page.getByTestId("ember-pane").getByTestId("composer-input").click();
}
/** Write until Ember has come down to watch. */
async function writeUntilDown(page: Page) {
  await expect(async () => {
    await page.keyboard.type("word ", { delay: 40 });
    await expect(onComposer(page)).toBeVisible({ timeout: 100 });
  }).toPass();
}

test.beforeEach(async () => { await resetMock(); });

test("Ember comes down to the composer, eats what is sent and goes back up, one flame in every frame, the sparks round its coals", async ({ page }) => {
  await openChat(page);
  await record(page);
  await writeUntilDown(page);
  // Its feet on the edge, at the right.
  const card = await page.getByTestId("ember-pane").locator(".ccard").boundingBox();
  const flame = await onComposer(page).boundingBox();
  if (!card || !flame) throw new Error("no composer or no Ember on it");
  // Its feet are 65 of the art's 72 units down.
  expect(Math.abs(flame.y + flame.height * 65 / 72 - card.y)).toBeLessThan(5);
  expect(card.x + card.width - flame.x - flame.width).toBeGreaterThan(0);
  expect(card.x + card.width - flame.x - flame.width).toBeLessThan(40);
  await page.keyboard.press("Enter");
  // One of its threads is done while it eats.
  await mockPost("thread/status?id=s-ember-team-post&status=attention&reason=finished");
  await expect(inHeader(page)).toBeVisible();
  await expect(page.getByTestId("ember-spark")).toHaveCount(3);
  const seen = await frames(page);
  expect(course(seen)).toEqual(["pane", "air", "composer", "air", "pane"]);
  expect(departures(seen)).toEqual([0, 0]);
  expect(Math.max(...seen.map((f) => f.morsels))).toBe(1);
  expect(seen.at(-1)).toMatchObject({ coals: false, morsels: 0 });
  // Coals and sparks stay where they are while it is away.
  const away = seen.filter((f) => f.flames[0]?.size === "composer");
  expect(away.every((f) => f.coals && f.sparks.length >= 3)).toBe(true);
});

test("a message sent while Ember is up is snapped out of the air over the composer, in one trip", async ({ page }) => {
  await openChat(page);
  await record(page);
  await page.keyboard.type("Yes");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("ember-air").getByTestId("ember-flame")).toBeVisible();
  await expect(inHeader(page)).toBeVisible();
  const seen = await frames(page);
  expect(course(seen)).toEqual(["pane", "air", "pane"]);
  expect(departures(seen)).toEqual([0]);
  expect(seen.at(-1)?.morsels).toBe(0);
  // Down to a little over the composer, and not onto it.
  const card = await page.getByTestId("ember-pane").locator(".ccard").boundingBox();
  const lowest = Math.max(...seen.flatMap((f) => f.flames.map((s) => s.y)));
  expect((card?.y ?? 0) - lowest).toBeGreaterThan(30);
  expect((card?.y ?? 0) - lowest).toBeLessThan(110);
});

test("a tap on Ember at the composer leaves the caret where it was, and a question sends it back up", async ({ page }) => {
  await openChat(page);
  await writeUntilDown(page);
  await page.keyboard.press("Meta+a");
  await page.keyboard.type("Draft notes");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  await onComposer(page).click();
  await expect(onComposer(page)).toHaveAttribute("data-motion", "boop");
  const input = page.getByTestId("ember-pane").getByTestId("composer-input");
  await expect(input).toBeFocused();
  await page.keyboard.type("the ");
  await expect(input).toHaveText("Draft the notes");
  await mockPost(`thread/status?id=s-ember-team-put&status=attention&reason=${encodeURIComponent("question: 404 or 422?")}`);
  await expect(inHeader(page)).toBeVisible();
  await expect(page.locator('[data-testid=ember-spark][data-thread="s-ember-team-put"]')).toHaveAttribute("data-asks", "true");
  await expect(input).toBeFocused();
});
