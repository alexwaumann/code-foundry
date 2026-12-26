import { writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockPost, resetMock, threadsOpenAsTabs } from "./fixtures";
import { choosePreview, previewIn } from "./prPreview";
import { layoutState, paneNode } from "./shell";
import { openLayout, PRS_TAB, prTab } from "./shell-pages";

/**
 * How long the pull request views take to show their content, the window's own beside the pull
 * requests preview as a page: a measure, not a test. BENCH=<file.json> runs it (WebKit only, one
 * worker) and writes every sample there, with the median and the slowest of each; BENCH_RUNS sets
 * the runs of each view (10). Sessions go original, preview, preview, original, each a fresh app.
 *
 * A sample is from the input (the press's pointerdown or keydown, in whichever document it lands)
 * to the first animation frame in which the content is laid out and on screen, read in that
 * document: every document of the window watches for the views' content from its start, so a
 * page made for the switch counts from its own first frame. The clock is the same for all of them
 * (performance.timeOrigin + now). Here pages are frames of the window's document, so this does not
 * see what a native page costs to start (a WKWebView and its process): that is measured in the
 * real window.
 */

type View = "original" | "preview";
type Op = "return to the pull request" | "Overview to Activity" | "Activity to Overview" | "return to the dashboard" | "open from a row, first paint" |
  "open from a row, content" | "return to a 1,000-row dashboard" | "return to a 700-comment pull request";

/** What says a view's content is there: the dashboard's rows, a pull request's Overview conversation, its Activity, and its title. */
const MARKERS: Record<View, { rows: string; pr: string; activity: string; title: string }> = {
  original: { rows: '[data-testid="prs-list"] [data-nav-key]', pr: '[data-testid="pr-comments"]', activity: '[data-testid="pr-timeline-list"]', title: '[data-testid="pr-title"]' },
  preview: { rows: ".queue-row", pr: ".overview .discussion", activity: ".discussion.timeline", title: ".review-header h1" },
};

const RUNS = Number(process.env.BENCH_RUNS ?? "10");
const samples: { view: View; op: Op; ms: number }[] = [];

test.describe.configure({ mode: "serial" });
test.beforeEach(async ({ page, browserName }) => {
  test.skip(!process.env.BENCH || browserName !== "webkit", "BENCH=<file.json> with WebKit only");
  test.setTimeout(10 * 60_000);
  await resetMock();
  await threadsOpenAsTabs();
  const selectors = [...new Set(Object.values(MARKERS).flatMap((m) => Object.values(m)))];
  // In every document the window makes, from its start.
  await page.addInitScript((watched: string[]) => {
    const now = () => performance.timeOrigin + performance.now();
    const bench = { input: 0, seen: {} as Record<string, number> };
    (window as unknown as { __bench: typeof bench }).__bench = bench;
    for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => { bench.input = now(); }, true);
    const shown = (selector: string) => {
      if (!innerWidth || !innerHeight) return false;
      for (const el of document.querySelectorAll(selector)) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) return true;
      }
      return false;
    };
    const frame = () => {
      const at = now();
      for (const selector of watched) if (bench.seen[selector] === undefined && shown(selector)) bench.seen[selector] = at;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, selectors);
});

test.afterAll(() => {
  if (!process.env.BENCH || !samples.length) return;
  const stats = (view: View, op: Op) => {
    const ms = samples.filter((s) => s.view === view && s.op === op).map((s) => s.ms).sort((a, b) => a - b);
    const mid = ms.length / 2;
    const median = ms.length % 2 ? (ms[Math.floor(mid)] ?? 0) : ((ms[mid - 1] ?? 0) + (ms[mid] ?? 0)) / 2;
    return { n: ms.length, median: Math.round(median * 10) / 10, slowest: Math.round((ms.at(-1) ?? 0) * 10) / 10 };
  };
  const ops = [...new Set(samples.map((s) => s.op))];
  const summary = ops.map((op) => ({ op, original: stats("original", op), preview: stats("preview", op) }));
  writeFileSync(process.env.BENCH, JSON.stringify({ runs: RUNS, summary, samples }, null, 2));
  console.log("| | Original median / slowest | Preview median / slowest | n |\n| --- | ---: | ---: | ---: |\n" +
    summary.map((s) => `| ${s.op} | ${String(s.original.median)} / ${String(s.original.slowest)} | ${String(s.preview.median)} / ${String(s.preview.slowest)} | ${String(s.original.n)} / ${String(s.preview.n)} |`).join("\n"));
});

/** Forgets what every document has seen, so that the next sample starts clean. */
async function reset(page: Page): Promise<void> {
  await Promise.all(page.frames().map((f) => f.evaluate(() => {
    const bench = (window as unknown as { __bench?: { input: number; seen: Record<string, number> } }).__bench;
    if (bench) { bench.input = 0; bench.seen = {}; }
  }).catch(() => undefined)));
}

/** From the last input in any document to the first frame that showed `selector`, in ms. */
async function sample(page: Page, selector: string): Promise<number> {
  let found = 0;
  await expect.poll(async () => {
    const all = await Promise.all(page.frames().map((f) => f.evaluate((s) => {
      const bench = (window as unknown as { __bench?: { input: number; seen: Record<string, number> } }).__bench;
      return bench ? { input: bench.input, seen: bench.seen[s] ?? 0 } : { input: 0, seen: 0 };
    }, selector).catch(() => ({ input: 0, seen: 0 }))));
    const input = Math.max(...all.map((a) => a.input));
    const seen = all.map((a) => a.seen).filter((t) => t >= input && t > 0);
    found = input && seen.length ? Math.min(...seen) - input : 0;
    return found;
  }, { timeout: 15_000 }).toBeGreaterThan(0);
  return found;
}

/** Presses `target`, then records how long `selector` took to show; a warm-up records nothing. */
async function measure(page: Page, view: View, op: Op, target: Locator, selector: string, warm = false): Promise<void> {
  await reset(page);
  await target.click();
  const ms = await sample(page, selector);
  if (!warm) samples.push({ view, op, ms });
}

const tab = (page: Page, id: string) => page.locator(`[data-testid="shell-tab"][data-tab-id="${id}"] [role="tab"]`);

/** The view's own Activity and Overview switches. */
async function inner(page: Page, view: View, name: "Activity" | "Overview"): Promise<Locator> {
  if (view === "original") return page.getByTestId(`pr-tab-${name.toLowerCase()}`);
  const frame = await previewIn(page, "p-1");
  return frame.getByRole("radio", { name }).or(frame.getByRole("tab", { name }));
}

async function open(page: Page, view: View, tabs: Record<string, unknown>[]): Promise<void> {
  if (view === "preview") await choosePreview(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openLayout(page, paneNode("p-1", tabs), "p-1");
}

const order: View[] = ["original", "preview", "preview", "original"];

for (const [session, view] of order.entries()) {
  test(`session ${String(session + 1)}: ${view}, tab returns and the inner tabs`, async ({ page }) => {
    const m = MARKERS[view];
    await open(page, view, [PRS_TAB, prTab(139)]);
    // Warm both, as a user who has visited them.
    await measure(page, view, "return to the pull request", tab(page, "t-pr-139"), m.pr, true);
    await measure(page, view, "return to the dashboard", tab(page, "t-prs"), m.rows, true);
    for (let i = 0; i < RUNS / 2; i++) {
      await measure(page, view, "return to the pull request", tab(page, "t-pr-139"), m.pr);
      await measure(page, view, "Overview to Activity", await inner(page, view, "Activity"), m.activity);
      await measure(page, view, "Activity to Overview", await inner(page, view, "Overview"), m.pr);
      await measure(page, view, "return to the dashboard", tab(page, "t-prs"), m.rows);
    }
  });

  test(`session ${String(session + 1)}: ${view}, a pull request opened from its row`, async ({ page }) => {
    const m = MARKERS[view];
    await open(page, view, [PRS_TAB]);
    for (let i = 0; i < RUNS / 2; i++) {
      const rows = view === "original" ? page.getByTestId("prs-list").locator("[data-nav-key]") : (await previewIn(page, "p-1")).locator(".queue-row");
      await expect(rows.first()).toBeVisible();
      await reset(page);
      await rows.filter({ hasText: "#139" }).first().click();
      const first = await sample(page, m.title);
      const content = await sample(page, m.pr);
      samples.push({ view, op: "open from a row, first paint", ms: first }, { view, op: "open from a row, content", ms: content });
      // Closed again, for the next open to make its tab anew.
      const root = (await layoutState()).spaces[0]?.root;
      const id = root?.t === "pane" ? root.tabs.find((t) => t.kind === "pullrequest")?.id : "";
      await page.evaluate(`__cfModule("/src/stores/layout.ts").then((m) => m.applyLayout({ op: "close_tab", tab: ${JSON.stringify(id ?? "")} }))`);
      await expect(page.locator('[data-testid="shell-tab"][data-kind="pullrequest"]')).toHaveCount(0);
    }
  });

  test(`session ${String(session + 1)}: ${view}, large lists`, async ({ page }) => {
    const m = MARKERS[view];
    await mockPost("gh/many-prs?count=1000");
    await mockPost("gh/pr-comment?number=145&count=700&body=Note");
    await open(page, view, [PRS_TAB, prTab(145)]);
    await measure(page, view, "return to a 700-comment pull request", tab(page, "t-pr-145"), m.pr, true);
    await measure(page, view, "return to a 1,000-row dashboard", tab(page, "t-prs"), m.rows, true);
    for (let i = 0; i < RUNS / 2; i++) {
      await measure(page, view, "return to a 700-comment pull request", tab(page, "t-pr-145"), m.pr);
      await measure(page, view, "return to a 1,000-row dashboard", tab(page, "t-prs"), m.rows);
    }
  });
}
