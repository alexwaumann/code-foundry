import { expect, test, type Locator, type Page } from "@playwright/test";
import { infoCardOff, mockPost, openApp, resetMock } from "./fixtures";
import { openRowThread } from "./shell-threads";
import { fullScreenSurface } from "./shell-surfaces";

/**
 * The worker card (docs/notes/worker-card.md, worker-card-under-header.md) over the mock's
 * lead with three workers (mock/workerCard.ts). What a component test cannot show: the card
 * updating in place in the virtualized list moves no row above it and is not remounted, a
 * frozen card folds and opens in the list, and the live card's pinned title line hands off
 * to and from the card with no jump while the list scrolls. Grouping, lines, states, the pin
 * decision and what folds the pinned line's lines are unit tested (lib/workerRuns.test.ts,
 * lib/workerPin.test.ts, components/thread/WorkerCard.test.tsx). SHOTS=<dir> saves the PR's
 * screenshots, dark and light.
 */

test.beforeEach(async () => {
  await resetMock();
  await infoCardOff();
});

type State = "live" | "needs" | "frozen" | "running" | "next-turn" | "long";

async function openLead(page: Page, state: State, scheme: "dark" | "light" = "dark"): Promise<void> {
  await openLeadOnly(page, state, scheme);
  await expect(page.getByTestId("thread-workers").first()).toBeVisible();
}

/** The lead of "long" open at the bottom: the card is far above (not mounted), its pinned line at the top. */
async function openLong(page: Page): Promise<void> {
  await openLeadOnly(page, "long");
  await expect(page.getByTestId("thread-workers-pin")).toBeVisible();
}

/** The lead open, with no card to wait for (running: no worker yet). */
async function openLeadOnly(page: Page, state: State, scheme: "dark" | "light" = "dark"): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.emulateMedia({ colorScheme: scheme });
  await mockPost(`workers?state=${state}`);
  await openApp(page);
  await openRowThread(page, "s-wl-lead");
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
}

/** Each mounted row above the card: its key and its top in the list's content (not the viewport, which follows the bottom). */
async function rowsAbove(page: Page): Promise<string[]> {
  return page.getByTestId("thread-timeline").evaluate((el) => {
    const scroller = el.querySelector(".scroller") ?? el;
    const rows = [...el.querySelectorAll<HTMLElement>("[data-row-type]")];
    const card = rows.findIndex((r) => r.dataset.rowType === "workers");
    const top = scroller.getBoundingClientRect().top - scroller.scrollTop;
    return rows.slice(0, card + 1).map((r) => `${r.dataset.index ?? ""}:${r.dataset.rowType ?? ""}@${String(Math.round(r.getBoundingClientRect().top - top))}`);
  });
}

test("the live card updates in place: a worker finishing moves no row above it and keeps the card", async ({ page }) => {
  await openLead(page, "live");
  const card = page.getByTestId("thread-workers");
  await expect(card.locator(".ttl")).toHaveText("Working with 3 threads");
  await expect(card.locator('[data-thread="s-wl-3"] [data-testid="thread-worker-state"]')).toHaveText("working");
  await shot(page, "worker-card-live-dark");
  const before = await rowsAbove(page);
  await card.evaluate((el) => {
    (el as HTMLElement & { cfMark?: boolean }).cfMark = true;
  });

  await mockPost("workers/step");
  await expect(card.locator('[data-thread="s-wl-3"] [data-testid="thread-worker-state"]')).toHaveText("finished");
  await expect(card.locator(".ttl")).toHaveText("Worked with 3 threads");
  await expect(page.getByText("All three fixes are in")).toBeVisible();
  // The same element: updated, not remounted.
  expect(await card.evaluate((el) => (el as HTMLElement & { cfMark?: boolean }).cfMark === true)).toBe(true);
  expect(await rowsAbove(page)).toEqual(before);
  await shot(page, "worker-card-stacked-dark");
});

test("a frozen card is one line; a click opens its lines and another folds it", async ({ page }) => {
  await openLead(page, "frozen");
  const cards = page.getByTestId("thread-workers");
  await expect(cards).toHaveCount(2);
  const frozen = cards.first();
  await expect(frozen).toHaveAttribute("data-folded", "true");
  await expect(frozen.getByTestId("thread-worker")).toHaveCount(0);
  await expect(cards.last().locator(".ttl")).toHaveText("Worked with 1 thread");
  await shot(page, "worker-card-frozen-dark");

  await frozen.locator("button.wh").click();
  await expect(frozen.getByTestId("thread-worker")).toHaveCount(3);
  await expect(frozen.locator('[data-thread="s-wl-3"] [data-testid="thread-worker-state"]')).toHaveText("working");
  await shot(page, "worker-card-frozen-open-dark");

  await frozen.locator("button.wh").click();
  await expect(frozen.getByTestId("thread-worker")).toHaveCount(0);
});

test("screenshots: light, and a worker that needs the user", async ({ page }) => {
  test.skip(!process.env.SHOTS, "only for the PR's screenshots");
  await openLead(page, "needs");
  await shot(page, "worker-card-needs-dark");
  for (const state of ["live", "needs", "frozen"] as const) {
    await openLead(page, state, "light");
    await shot(page, `worker-card-${state}-light`);
  }
  await openLead(page, "frozen", "light");
  await page.getByTestId("thread-workers").first().locator("button.wh").click();
  await shot(page, "worker-card-frozen-open-light");
  await openLead(page, "live", "light");
  await mockPost("workers/step");
  await expect(page.getByText("All three fixes are in")).toBeVisible();
  await shot(page, "worker-card-stacked-light");
});

/** The right edges on screen of a card's (or the pinned line's) title time, its chevron (null without one) and each line's time. */
async function rightEdges(el: Locator): Promise<{ time: number; chev: number | null; lines: number[] }> {
  return el.evaluate((n) => ({
    time: n.querySelector('.wh [data-testid="thread-workers-time"]')?.getBoundingClientRect().right ?? -1,
    chev: n.querySelector(".wh .chev")?.getBoundingClientRect().right ?? null,
    lines: [...n.querySelectorAll(".wl .tm")].map((t) => t.getBoundingClientRect().right),
  }));
}

/** The title line's last thing (the time, or the chevron after it) ends on the lines' times' right edge. */
function endsOnLines(e: { time: number; chev: number | null; lines: number[] }): void {
  const end = e.chev ?? e.time;
  expect(e.lines.length).toBeGreaterThan(0);
  for (const r of e.lines) expect(Math.abs(end - r)).toBeLessThan(0.5);
  if (e.chev !== null) expect(e.time).toBeLessThan(e.chev - 12);
}

test("the title line ends on the lines' right edge: the live card's time, the pinned line's and a frozen card's chevron", async ({ page }) => {
  // What the title line holds in each state (no circle, which chevron): WorkerCard.test.tsx.
  await openLead(page, "live");
  const live = await rightEdges(page.getByTestId("thread-workers"));
  expect(live.chev).toBeNull();
  endsOnLines(live);

  await openLong(page);
  const pin = page.getByTestId("thread-workers-pin");
  await pin.getByRole("button", { name: /threads: Working with 3 threads/ }).click();
  await expect(page.getByTestId("thread-workers-pin-lines")).toBeVisible();
  endsOnLines(await rightEdges(pin));

  await openLead(page, "frozen");
  const frozen = page.getByTestId("thread-workers").first();
  await frozen.locator("button.wh").click();
  await expect(frozen.getByTestId("thread-worker")).toHaveCount(3);
  endsOnLines(await rightEdges(frozen));
});

/**
 * SHOTS=<dir>: close-ups of the title line at 2x, dark and light: the live card, the pinned line
 * folded and opened, a frozen card folded and opened. Waits only on what main has too, so it
 * makes the PR's before shots as well.
 */
test.describe("title line screenshots", () => {
  test.use({ deviceScaleFactor: 2 });
  for (const scheme of ["dark", "light"] as const) {
    test(`title line screenshots (${scheme})`, async ({ page }) => {
      test.skip(!process.env.SHOTS, "only for the PR's screenshots");
      const around = async (el: Locator, name: string) => {
        await page.mouse.move(1270, 10);
        const b = await el.boundingBox();
        if (!b) throw new Error(`nothing to shoot for ${name}`);
        await page.screenshot({ path: `${String(process.env.SHOTS)}/title-${name}-${scheme}.png`, scale: "device", clip: { x: b.x - 16, y: b.y - 16, width: b.width + 32, height: b.height + 32 } });
      };
      await openLead(page, "live", scheme);
      await around(page.getByTestId("thread-workers"), "live");
      await openLeadOnly(page, "long", scheme);
      const pin = page.getByTestId("thread-workers-pin");
      await expect(pin).toHaveAttribute("data-pinned", "true");
      await around(pin, "pinned");
      await pin.getByRole("button").first().click();
      await expect(page.getByTestId("thread-workers-pin-lines")).toBeVisible();
      await around(pin, "pinned-open");
      await openLead(page, "frozen", scheme);
      const frozen = page.getByTestId("thread-workers").first();
      await around(frozen, "frozen");
      await frozen.locator("button.wh").click();
      await expect(frozen.getByTestId("thread-worker")).toHaveCount(3);
      await around(frozen, "frozen-open");
    });
  }
});

/** One look at the thread pane: where the scroll is, the card's title line in the flow (the track), the pinned line, the visible title lines and each mounted row's place. */
interface Look {
  scrollTop: number;
  maxScroll: number;
  /** Where the line rests once pinned (its sticky top), on screen. */
  edge: number;
  /** What it rests below, on screen: the scroll area's top edge, or the find bar's bottom while that is open. */
  above: number;
  /** The card's title line's top in the flow (the pinned line's track). */
  track: number;
  /** The pinned line's top on screen. */
  pin: number;
  pinned: boolean;
  /** Title lines that read "… with 3 threads", are not hidden, are in the scroll area and are what is under their own middle. */
  titles: number;
  /** The real card's top and left/width when mounted (it is under the pinned line in the flow). */
  card: { top: number; left: number; width: number } | null;
  pinBox: { left: number; width: number };
  /**
   * Each point of the gap between `above` and the pinned line that is below the card's title in the flow (above
   * that, the rows above the card show, as they should), and whether what is there is the pinned line's skirt
   * (the line's own element: a pseudo-element hits as its element) rather than a row of the thread.
   */
  gap: { y: number; skirt: boolean }[];
  /** Each mounted row's offset in the list (its transform), by index. */
  rows: Record<string, string>;
}

async function look(page: Page): Promise<Look> {
  return page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>('[data-testid="thread-pane"] [data-testid="thread-timeline"]');
    const pin = sc?.querySelector<HTMLElement>('[data-testid="thread-workers-pin"]');
    const track = pin?.parentElement;
    if (!sc || !pin || !track) throw new Error("no pinned line");
    const box = sc.getBoundingClientRect();
    const p = pin.getBoundingClientRect();
    const titles = [...sc.querySelectorAll<HTMLElement>(".wcard .wh")].filter((el) => {
      if (!/with 3 threads/.test(el.textContent)) return false;
      if (getComputedStyle(el).visibility !== "visible") return false;
      const r = el.getBoundingClientRect();
      if (r.bottom <= box.top || r.top >= box.bottom) return false;
      const hit = document.elementFromPoint(r.left + r.width / 2, Math.max(r.top, box.top) + 2);
      return hit !== null && el.contains(hit);
    }).length;
    const card = sc.querySelector<HTMLElement>("[data-pin-source]")?.getBoundingClientRect();
    const rows: Record<string, string> = {};
    for (const r of sc.querySelectorAll<HTMLElement>("[data-index]")) rows[r.dataset.index ?? ""] = r.style.transform;
    const find = document.querySelector<HTMLElement>('[data-testid="thread-pane"] [data-testid="thread-find"]');
    const above = find ? find.getBoundingClientRect().bottom : box.top;
    const trackTop = track.getBoundingClientRect().top;
    const gap: { y: number; skirt: boolean }[] = [];
    for (let y = Math.ceil(above) + 0.5; y < p.top; y += 1) {
      if (y <= trackTop) continue;
      const hit = document.elementFromPoint(p.left + p.width / 2, y);
      gap.push({ y, skirt: hit === pin });
    }
    return {
      scrollTop: sc.scrollTop,
      maxScroll: sc.scrollHeight - sc.clientHeight,
      edge: box.top + parseFloat(getComputedStyle(pin).top),
      above,
      track: trackTop,
      pin: p.top,
      pinned: pin.dataset.pinned === "true",
      titles,
      card: card ? { top: card.top, left: card.left, width: card.width } : null,
      pinBox: { left: p.left, width: p.width },
      gap,
      rows,
    };
  });
}

/** Scrolls the thread's list to `top` and waits two frames, so the virtualizer has drawn and the line has measured. */
async function scrollList(page: Page, top: number): Promise<Look> {
  await page.evaluate(async (t) => {
    const sc = document.querySelector<HTMLElement>('[data-testid="thread-pane"] [data-testid="thread-timeline"]');
    if (sc) sc.scrollTop = t;
    for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
  }, top);
  return look(page);
}

/** What must hold at every step, and between two steps. */
function checkStep(prev: Look | null, cur: Look): void {
  const at = `at scrollTop ${String(cur.scrollTop)}`;
  // (a) Exactly one title line shows.
  expect(cur.titles, at).toBe(1);
  // It rests 8px (--float-gap, the composer pill's gap) below the top edge, or below the find bar.
  expect(Math.abs(cur.edge - (cur.above + 8)), at).toBeLessThan(0.5);
  // Pinned, nothing of the thread shows in that gap: what scrolled under the line is under its skirt.
  if (cur.pinned) for (const g of cur.gap) expect(g.skirt, `${at}: the gap at y ${String(g.y)}`).toBe(true);
  // (c) Pinned exactly when the card's title would be above the top edge; held there, else on the card's own title.
  expect(cur.pinned, at).toBe(cur.track < cur.edge - 0.5);
  expect(Math.abs(cur.pin - Math.max(cur.track, cur.edge)), at).toBeLessThan(0.5);
  if (!cur.pinned && cur.card) {
    expect(Math.abs(cur.pin - cur.card.top), at).toBeLessThan(0.5);
    expect(Math.abs(cur.pinBox.left - cur.card.left), at).toBeLessThan(0.5);
    expect(Math.abs(cur.pinBox.width - cur.card.width), at).toBeLessThan(0.5);
  }
  if (!prev) return;
  // (b) It never moves more than the scroll did.
  expect(Math.abs(cur.pin - prev.pin), at).toBeLessThanOrEqual(Math.abs(cur.scrollTop - prev.scrollTop) + 0.5);
  // (d) No row of the list moves in it when the line pins or lets go.
  for (const [i, t] of Object.entries(cur.rows)) if (i in prev.rows) expect(t, `${at}: row ${i}`).toBe(prev.rows[i]);
}

/**
 * Scrolls a long thread with a live card step by step from where its title is in view down
 * to the bottom and back up, then pixel by pixel across the hand-off, checking each step
 * (checkStep); both sides of the hand-off must have been seen.
 */
async function walk(page: Page): Promise<void> {
  // The user scrolls up first: the list stops following the bottom, and the steps below are the list's own scrolls.
  const list = page.getByTestId("thread-pane").getByTestId("thread-timeline");
  await list.hover();
  await page.mouse.wheel(0, -400);
  await expect(list).not.toHaveAttribute("data-at-bottom", "true");
  // The scroll at which the card's title meets the top edge, and a start where it is up to 160px under it. Far
  // off, the card's place is the virtualizer's estimate: near it, its rows are measured, so look again until it holds.
  let base = await look(page);
  let at = base.scrollTop + (base.track - base.edge);
  for (let i = 0; i < 5; i++) {
    base = await scrollList(page, Math.max(0, at - 160));
    const next = base.scrollTop + (base.track - base.edge);
    if (Math.abs(next - at) < 0.5) break;
    at = next;
  }
  const from = Math.max(0, at - 160);
  const seen = { pinned: 0, free: 0, gap: 0 };
  const STEP = 37;
  let prev: Look | null = null;
  const visit = async (top: number) => {
    const cur = await scrollList(page, top);
    // The list took the scroll (it did not go back to following the bottom).
    expect(Math.abs(cur.scrollTop - top)).toBeLessThan(1);
    checkStep(prev, cur);
    seen[cur.pinned ? "pinned" : "free"]++;
    // Held at rest with the card's title above the whole gap: all of the gap's 8 pixels were looked at.
    if (cur.pinned && cur.gap.length >= 8) seen.gap++;
    prev = cur;
  };
  await visit(from);
  // Short of the bottom: within 48px of it the list follows the bottom again and would undo the steps.
  const max = base.maxScroll - 60;
  for (let t = from + STEP; t < max; t += STEP) await visit(t);
  for (let t = max - STEP; t > from; t -= STEP) await visit(t);
  // Pixel by pixel across the hand-off, down and back up.
  for (let t = at - 6; t <= at + 6; t++) await visit(t);
  for (let t = at + 6; t >= at - 6; t--) await visit(t);
  // Both sides of the hand-off were seen.
  expect(seen.pinned).toBeGreaterThan(10);
  expect(seen.free).toBeGreaterThan(8);
  expect(seen.gap).toBeGreaterThan(10);
}

test.describe("the pinned line", () => {
  test("hands off from the card's own title to the top edge and back with no jump, at the default size", async ({ page }) => {
    await openLong(page);
    // At the bottom the live card is far above: its title line is pinned.
    await expect(page.getByTestId("thread-workers-pin")).toHaveAttribute("data-pinned", "true");
    await walk(page);
  });

  test("in a 480px pane", async ({ page }) => {
    await openLong(page);
    const pane = page.getByTestId("thread-pane");
    // 480px: the window less the sidebar's and the frame's width.
    const extra = await page.evaluate(() => window.innerWidth - (document.querySelector('[data-testid="thread-pane"]')?.getBoundingClientRect().width ?? 0));
    await page.setViewportSize({ width: Math.round(480 + extra), height: 900 });
    await expect.poll(async () => Math.round((await pane.boundingBox())?.width ?? 0)).toBeLessThanOrEqual(480);
    await walk(page);
  });

  test("with the thread info card open beside the conversation", async ({ page }) => {
    await openLong(page);
    await page.setViewportSize({ width: 1500, height: 1000 });
    await page.getByTestId("thread-info-toggle").click();
    await expect(page.getByTestId("thread-info-card")).toBeVisible();
    await walk(page);
  });

  test("full screen, with the floating composer", async ({ page }) => {
    await openLong(page);
    await fullScreenSurface(page, "thread-pane");
    await walk(page);
  });

  test("sits 8px under the find bar while it is open", async ({ page }) => {
    await openLong(page);
    await page.getByTestId("thread-pane").getByTestId("thread-timeline").click({ position: { x: 5, y: 300 } });
    await page.keyboard.press("Meta+f");
    const find = page.getByTestId("thread-find");
    await expect(find).toBeVisible();
    const pin = page.getByTestId("thread-workers-pin");
    await expect(pin).toHaveAttribute("data-pinned", "true");
    const [f, p] = await Promise.all([find.boundingBox(), pin.boundingBox()]);
    expect(Math.abs((p?.y ?? 0) - ((f?.y ?? 0) + (f?.height ?? 0) + 8))).toBeLessThan(0.5);
    await walk(page);
  });

  test("a reply arriving while it is pinned and the list follows the bottom moves it by nothing", async ({ page }) => {
    await openLong(page);
    const pin = page.getByTestId("thread-workers-pin");
    await expect(pin).toHaveAttribute("data-pinned", "true");
    await expect(page.getByTestId("thread-pane").getByTestId("thread-timeline")).toHaveAttribute("data-at-bottom", "true");
    // Every frame from before the reply lands until it shows: the line's top on screen.
    const tops = page.evaluate(async () => {
      const el = document.querySelector('[data-testid="thread-workers-pin"]');
      const out: number[] = [];
      const until = performance.now() + 2500;
      while (performance.now() < until) {
        out.push(el?.getBoundingClientRect().top ?? -1);
        if (document.body.textContent.includes("question 101")) break;
        await new Promise((r) => requestAnimationFrame(r));
      }
      for (let i = 0; i < 10; i++) {
        out.push(el?.getBoundingClientRect().top ?? -1);
        await new Promise((r) => requestAnimationFrame(r));
      }
      return out;
    });
    await mockPost("workers/step");
    const seen = await tops;
    await expect(page.getByText("Answered the code block worker's question 101")).toBeVisible();
    expect(new Set(seen).size, `tops: ${seen.join(",")}`).toBe(1);
    await expect(pin).toHaveAttribute("data-pinned", "true");
  });

  test("opens the card's lines over the thread, on top of the rows; a wheel folds them; the card in view has no button", async ({ page }) => {
    // Which events fold them, and what a line opens: WorkerCard.test.tsx ("WorkerPin: when the lines fold").
    await openLong(page);
    const pin = page.getByTestId("thread-workers-pin");
    await pin.getByRole("button", { name: /threads: Working with 3 threads/ }).click();
    const lines = page.getByTestId("thread-workers-pin-lines");
    await expect(lines.getByTestId("thread-worker")).toHaveCount(3);
    // Over the rows: what is under the last line's middle is that line.
    const last = lines.getByTestId("thread-worker").last();
    expect(
      await last.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return hit !== null && el.contains(hit);
      }),
    ).toBe(true);
    await shot(page, "worker-pin-open-dark");
    await page.getByTestId("thread-pane").getByTestId("thread-timeline").hover({ position: { x: 300, y: 500 } });
    await page.mouse.wheel(0, -60);
    await expect(lines).toHaveCount(0);

    // Scrolled to the card: the line is the card's title in the flow, no button.
    await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>('[data-testid="thread-pane"] [data-testid="thread-timeline"]');
      if (sc) sc.scrollTop = 0;
    });
    await expect(pin).not.toHaveAttribute("data-pinned", "true");
    await expect(pin.getByRole("button")).toHaveCount(0);
  });
});

test.describe("placement under the turn's header", () => {
  test("first turn: the card appears under Working at the first worker and grows; rows above it never move; the turn's end moves nothing", async ({ page }) => {
    await openLeadOnly(page, "running");
    const pane = page.getByTestId("thread-pane");
    await expect(pane.getByText("Split the three fixes across worker threads")).toBeVisible();
    await expect(pane.getByTestId("thread-workers")).toHaveCount(0);
    await mockPost("workers/step");
    const card = pane.getByTestId("thread-workers");
    await expect(card.getByTestId("thread-worker")).toHaveCount(1);
    // The card is the row right under the running header.
    const order = () => pane.locator("[data-row-type]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rowType));
    expect((await order()).slice(0, 3)).toEqual(["user", "header", "workers"]);
    const before = await rowsAbove(page);
    await card.evaluate((el) => {
      (el as HTMLElement & { cfMark?: boolean }).cfMark = true;
    });
    await mockPost("workers/step");
    await mockPost("workers/step");
    await expect(card.getByTestId("thread-worker")).toHaveCount(3);
    expect(await rowsAbove(page)).toEqual(before);
    await mockPost("workers/step");
    await expect(pane.getByText("Three workers are running")).toBeVisible();
    expect((await order()).slice(0, 3)).toEqual(["user", "header", "workers"]);
    expect(await rowsAbove(page)).toEqual(before);
    expect(await card.evaluate((el) => (el as HTMLElement & { cfMark?: boolean }).cfMark === true)).toBe(true);
  });

  test("the next turn starts with the carried-over card under Working", async ({ page }) => {
    await openLead(page, "next-turn");
    const cards = page.getByTestId("thread-pane").getByTestId("thread-workers");
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toHaveAttribute("data-folded", "true");
    const order = await page.getByTestId("thread-pane").locator("[data-row-type]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rowType));
    expect(order.slice(-3)).toEqual(["header", "workers", "tool"]);
    await expect(cards.last().getByTestId("thread-worker")).toHaveCount(1);
  });
});

/**
 * SHOTS=<dir>: the PR's before and after screenshots, dark and light, at 2x: the first
 * turn with two threads just started, that turn ended, a worker reported, the next turn just
 * started, the bottom of a long thread (the pinned line), the pinned line opened and the find bar open (1280x1100),
 * and the top of the thread close up with the pinned line, with and without the find bar. Waits only
 * on text both before and after have, so it runs against main too.
 */
test.describe("placement screenshots", () => {
  test.use({ deviceScaleFactor: 2 });
  for (const scheme of ["dark", "light"] as const) placementShots(scheme);
});

function placementShots(scheme: "dark" | "light"): void {
  test(`placement screenshots (${scheme})`, async ({ page }) => {
    test.skip(!process.env.SHOTS, "only for the PR's screenshots");
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1280, height: 1100 });
    await page.emulateMedia({ colorScheme: scheme });
    const pane = page.getByTestId("thread-pane");
    const snap = async (name: string) => {
      await page.mouse.move(1270, 890);
      // The list settles at the bottom and the clock ticks over: two frames.
      await page.evaluate(async () => {
        for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
      });
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png`, scale: "device" });
    };
    // The top of the thread's scroll area, close up: the gap above the pinned line.
    const snapTop = async (name: string) => {
      const box = await pane.getByTestId("thread-timeline").boundingBox();
      if (!box) throw new Error("no thread list");
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png`, scale: "device", clip: { x: box.x, y: box.y - 40, width: box.width, height: 200 } });
    };
    await mockPost("workers?state=running");
    await openApp(page);
    await openRowThread(page, "s-wl-lead");
    await mockPost("workers/step");
    await mockPost("workers/step");
    await expect(pane.getByText('--name "Resize across collapsed panes"')).toBeVisible();
    await snap("first-turn-started");
    await mockPost("workers/step");
    await mockPost("workers/step");
    await expect(pane.getByText("Three workers are running")).toBeVisible();
    await snap("turn-ended");
    await openLeadOnly(page, "live", scheme);
    await expect(pane.getByText("#798 is merged")).toBeVisible();
    await snap("worker-reported");
    await openLeadOnly(page, "next-turn", scheme);
    await expect(pane.getByText("also bump the cache key")).toBeVisible();
    await snap("next-turn-started");
    await openLeadOnly(page, "long", scheme);
    await expect(pane.getByText("question 24:", { exact: false })).toBeVisible();
    await snap("long-bottom");
    await snapTop("pin-top");
    const toggle = pane.getByTestId("thread-workers-pin").getByRole("button");
    if ((await toggle.count()) > 0) {
      await toggle.click();
      await expect(pane.getByTestId("thread-workers-pin-lines")).toBeVisible();
      await snap("pinned-open");
      await page.keyboard.press("Escape");
    }
    // The find bar open: the line rests under it.
    await pane.getByTestId("thread-timeline").click({ position: { x: 5, y: 300 } });
    await page.keyboard.press("Meta+f");
    await expect(pane.getByTestId("thread-find")).toBeVisible();
    await snap("long-find");
    await snapTop("pin-top-find");
  });
}
