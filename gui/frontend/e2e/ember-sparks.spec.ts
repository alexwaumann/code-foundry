import { expect, test, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

/**
 * Ember's sparks in the real header (docs/notes/ember-flame.md). Which threads have one,
 * the places, the names, the news, the timing and the way a spark flies: src/lib/emberSparks.test.ts,
 * src/components/ember/rig/crew.test.ts and src/components/ember/EmberSparks.test.tsx.
 */
const POST = "s-ember-team-post";
const spark = (page: Page, id: string) => page.locator(`[data-testid="ember-spark"][data-thread="${id}"]`);
const art = (page: Page, id: string) => page.locator(`[data-testid="ember-spark-art"][data-thread="${id}"]`);

async function openChat(page: Page) {
  await resetMock();
  await mockPost("ember?enabled=true");
  await openApp(page);
  await page.getByTestId("sidebar-ember").click();
  await expect(page.getByTestId("ember-spark")).toHaveCount(4);
}

/** How far a spark's middle is from its place, in pixels, and from the feet of Ember. */
async function landed(page: Page, id: string) {
  const [drawn, place, flame] = await Promise.all([
    art(page, id).boundingBox(), spark(page, id).boundingBox(), page.getByTestId("ember-title").getByTestId("ember-flame").boundingBox(),
  ]);
  if (!drawn || !place || !flame) return null;
  return {
    aside: Math.round(Math.abs(drawn.x + drawn.width / 2 - place.x - place.width / 2)),
    // Its feet are 26 of its art's 28 units down, Ember's 65 of 72.
    above: Math.round(Math.abs(drawn.y + drawn.height * 26 / 28 - flame.y - flame.height * 65 / 72)),
  };
}

test("a thread that starts is spat out onto Ember's floor line, and leaves when it is done", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openChat(page);
  const flame = page.getByTestId("ember-title").getByTestId("ember-flame");
  await mockPost(`thread/status?id=${POST}&status=attention&reason=finished`);
  await expect(flame).toHaveAttribute("data-motion", "return");
  await expect(spark(page, POST)).toHaveCount(0);
  await expect(art(page, POST)).toHaveCount(0);
  await expect(flame).not.toHaveAttribute("data-motion", "return");
  await mockPost(`thread/status?id=${POST}&status=busy&reason=working`);
  await expect(flame).toHaveAttribute("data-motion", "send");
  await expect(art(page, POST)).toHaveCount(1);
  await expect.poll(async () => {
    const at = await landed(page, POST);
    return at !== null && at.aside <= 1 && at.above <= 2;
  }).toBe(true);
});

test("the sparks keep clear of the header's buttons and of each other at every width", async ({ page }) => {
  await openChat(page);
  const boxes = () => page.getByTestId("thread-header").evaluate((header) =>
    Array.from(header.querySelectorAll('[data-testid="pane-actions"] button, [data-testid="ember-sparks-more"]'), (el) => {
      const { left, right, height } = el.getBoundingClientRect();
      return { left, right, height, spark: (el as HTMLElement).dataset.testid === "ember-spark" };
    }).filter((b) => b.right > b.left).sort((a, b) => a.left - b.left));
  const overlap = (all: Awaited<ReturnType<typeof boxes>>) => all.some((b, i) => i > 0 && b.left < (all[i - 1]?.right ?? 0));
  for (const [width, sparks] of [[1280, 4], [760, 4], [600, 4]] as const) {
    await page.setViewportSize({ width, height: 760 });
    await expect(page.getByTestId("ember-spark")).toHaveCount(sparks);
    await expect.poll(async () => overlap(await boxes())).toBe(false);
    for (const box of (await boxes()).filter((b) => b.spark)) {
      expect(box.right - box.left).toBeGreaterThanOrEqual(24);
      expect(box.height).toBeGreaterThanOrEqual(24);
    }
  }
});

test("a click on a spark opens its thread", async ({ page }) => {
  await openChat(page);
  await spark(page, POST).click();
  await expect(page.getByTestId("ember-pane")).toHaveCount(0);
  await expect(page.locator(`[data-thread-id="${POST}"]`).first()).toBeVisible();
});

test("the sparks go with Ember through its leaps, each drawn once in every frame", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openChat(page);
  await expect(page.getByTestId("ember-spark-art")).toHaveCount(4);
  await page.evaluate(() => {
    const seen: { size: string; threads: string[] }[] = [];
    Object.assign(window, { seen });
    const note = () => {
      seen.push({
        size: Array.from(document.querySelectorAll<HTMLElement>("[data-testid=ember-flame]"), (el) => el.dataset.size).join("+"),
        threads: Array.from(document.querySelectorAll<HTMLElement>("[data-testid=ember-spark-art]"), (el) => el.dataset.thread ?? ""),
      });
      requestAnimationFrame(note);
    };
    requestAnimationFrame(note);
  });
  const inAir = () => page.waitForFunction(() => document.querySelector("[data-testid=ember-air] [data-testid=ember-flame]") !== null);
  // Home, where the number stands for them. One is done before Ember is there.
  await page.evaluate(`__cfModule("/src/stores/ui.ts").then(m => { m.useUiStore.getState().select({ kind: "thread", id: "s-1" }) })`);
  await inAir();
  await mockPost(`thread/status?id=${POST}&status=attention&reason=finished`);
  await expect(page.getByTestId("sidebar-ember").getByTestId("ember-flame")).toBeVisible();
  await expect(page.getByTestId("ember-spark-art")).toHaveCount(0);
  await expect(page.getByTestId("ember-row-threads")).toHaveText("3 threads");
  // And out again, while it starts once more.
  await page.getByTestId("sidebar-ember").click();
  await inAir();
  await mockPost(`thread/status?id=${POST}&status=busy&reason=working`);
  await expect(page.getByTestId("ember-spark")).toHaveCount(4);
  await expect(page.getByTestId("ember-spark-art")).toHaveCount(4);
  const seen = await page.evaluate(() => (window as unknown as { seen: { size: string; threads: string[] }[] }).seen);
  expect(seen.filter((f) => new Set(f.threads).size < f.threads.length)).toEqual([]);
  expect(seen.filter((f) => f.size === "air" && f.threads.length < 3)).toEqual([]);
});
