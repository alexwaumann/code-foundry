import { writeFileSync } from "node:fs";
import { expect, test, type Frame, type Page } from "@playwright/test";
import { CF, mockPost, mockUrl, resetMock, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, rowNode, seedLayout, threadTab } from "./shell";
import { PRS_TAB, SLUG } from "./shell-pages";
import { diffTab } from "./shell-surfaces";

/**
 * How fast the Diff Viewer, the Diff tabs' page, draws them: a first open, a return to the tab, a
 * file of 5,000 changed lines and a comparison of 500 files, for a checkout, and the first open
 * and the return for a pull request. Opt-in, with MEASURE=<file.csv>: it takes minutes, and its
 * numbers are for a pull request's body, not a pass.
 *
 * The mock answers in no time, so a number here is the frontend's alone. A page runs in an iframe
 * where the window has a WKWebView (page-port.ts).
 *
 * A page's first open costs here what it does not in the window: its 40-odd module and CSS files
 * come through Playwright's routes, about 500 ms, where the window hands them over from memory in
 * about 40. So compare a run here with one of the same build of main, and take the window
 * (`make gui-drive`) for what a user waits.
 *
 * Each case: WARM runs left out, then RUNS. Times are wall-clock milliseconds from the action in
 * the window to the first animation frame in which the document that draws the view shows it.
 */

const RUNS = Number(process.env.MEASURE_RUNS ?? 10);
const WARM = 2;
const OUT = process.env.MEASURE ?? "";

test.skip(!OUT, "MEASURE=<file.csv>");
test.describe.configure({ mode: "serial" });
test.setTimeout(20 * 60_000);

const rows: string[] = ["case,unit,samples"];

/**
 * In every document, before its own scripts: `__when(name)` resolves with Date.now() at the first
 * animation frame in which `name` holds. Date.now() is the one clock that a page and the window share.
 */
const RECORDER = () => {
  const tests: Record<string, () => boolean> = {
    // A row of code, laid out, in the diff library's shadow root.
    code: () => [...document.querySelectorAll("diffs-container")].some((host) => {
      const row = host.shadowRoot?.querySelector("[data-line]");
      return !!row && row.getBoundingClientRect().height > 0 && innerWidth > 0;
    }),
    // A row of the page's list of changed files.
    list: () => {
      const row = document.querySelector('[role="listbox"][aria-label="Changed files"] [role="option"]');
      return !!row && row.getBoundingClientRect().height > 0 && innerWidth > 0;
    },
  };
  const w = window as unknown as { __when: (name: string) => Promise<number> };
  w.__when = (name) => new Promise((resolve) => {
    const check = () => {
      if (tests[name]?.()) resolve(Date.now());
      else requestAnimationFrame(check);
    };
    check();
  });
};

/** The page's document: the iframe in view. */
async function pageFrame(page: Page): Promise<Frame> {
  const handle = await page.waitForSelector(SHOWN_PAGE);
  const frame = await handle.contentFrame();
  if (!frame) throw new Error("no page");
  return frame;
}

/** When `name` first holds in the page, in Date.now() terms. */
async function when(page: Page, name: "code" | "list"): Promise<number> {
  const doc = await pageFrame(page);
  await doc.waitForFunction(() => "__when" in window);
  return doc.evaluate((n) => (window as unknown as { __when: (name: string) => Promise<number> }).__when(n), name);
}

/** Runs `action` in the window and gives the Date.now() just before it. */
const act = (page: Page, action: string): Promise<number> => page.evaluate(`(() => { const at = Date.now(); ${action}; return at; })()`);
const command = (name: string, args: Record<string, unknown>) => `__cfModule("/src/stores/commands.ts").then((m) => m.runCommand(${JSON.stringify(name)}, ${JSON.stringify(args)}))`;

const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] ?? NaN;
};

function record(name: string, samples: number[]) {
  rows.push(`${name},ms,${samples.join(" ")}`);
  console.log(`${name.padEnd(28)} median ${quantile(samples, 0.5).toFixed(0).padStart(5)}  p95 ${quantile(samples, 0.95).toFixed(0).padStart(5)} ms`);
}

async function setUp(page: Page) {
  await resetMock();
  await page.addInitScript(RECORDER);
  await nativePages(page);
}

/** The window again, with the thread alone and the layout the mock was seeded with. */
async function freshWindow(page: Page) {
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-1")])]), "p-1");
  await openShellApp(page);
  await expect.poll(() => page.evaluate(`__cfModule("/src/stores/commands.ts").then((m) => m.useCommandsStore.getState().contextKey !== null)`)).toBe(true);
}

/** `samples` of: a fresh window, then diff.open of `args` until `name` shows. */
async function opens(page: Page, args: Record<string, unknown>, name: "code" | "list"): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < WARM + RUNS; i++) {
    await freshWindow(page);
    const at = await act(page, command("diff.open", args));
    const shown = await when(page, name);
    if (i >= WARM) out.push(shown - at);
  }
  return out;
}

/** A pane with the Diff tab and the Pull Requests page: from the page to the tab, until its code shows. */
async function returns(page: Page, tab: Record<string, unknown>, kind: string): Promise<number[]> {
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-1")]), paneNode("p-2", [tab, PRS_TAB], String(tab.id))], [0.5, 0.5]), "p-2");
  await openShellApp(page);
  await when(page, "code");
  const click = (k: string) => act(page, `document.querySelector('[data-testid="shell-tab"][data-kind="${k}"] [role="tab"]').click()`);
  const out: number[] = [];
  for (let i = 0; i < WARM + RUNS; i++) {
    await click("prs");
    await expect(page.locator('[data-testid="shell-tab"][data-kind="prs"][data-active]')).toBeVisible();
    // Long enough for the window to settle and the page to be put away.
    await page.waitForTimeout(400);
    const at = await click(kind);
    const shown = await when(page, "code");
    if (i >= WARM) out.push(shown - at);
  }
  return out;
}

const LONG = `${CF}/generated/long.ts`;
const longText = Array.from({ length: 5000 }, (_, i) => `export const line${String(i + 1)} = ${String(i + 1)}; // a line of a file of five thousand`).join("\n");

test("checkout", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setUp(page);
  record("first open", await opens(page, { path: `${CF}/README.md` }, "code"));
  record("return to the tab", await returns(page, { ...diffTab("s-1"), id: "t-diff" }, "diff"));
  // As a body: the text is too long for the address.
  expect((await fetch(`${mockUrl}/__mock/fs/write?path=${encodeURIComponent(LONG)}`, { method: "POST", body: longText })).ok).toBe(true);
  record("5,000 changed lines", await opens(page, { path: LONG }, "code"));
  await mockPost("compare/files?count=500");
  record("500 files: the list", await opens(page, {}, "list"));
});

test("pull request", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setUp(page);
  // #142: the mock's #145 has no head commit for a page's read.
  record("pr: first open", await opens(page, { repo: SLUG, number: 142 }, "code"));
  record("pr: return to the tab", await returns(page, { id: "t-prd", kind: "prdiff", title: "Diff #142", params: { slug: SLUG, number: "142" } }, "prdiff"));
});

test.afterAll(() => {
  if (OUT && rows.length > 1) writeFileSync(OUT, `${rows.join("\n")}\n`);
});
