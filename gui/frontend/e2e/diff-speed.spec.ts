import { writeFileSync } from "node:fs";
import { expect, test, type Frame, type Page } from "@playwright/test";
import { bundledPlugin, devPlugin } from "./devPlugin";
import { CF, mockPost, mockUrl, resetMock } from "./fixtures";
import { nativePages } from "./page-port";
import { openShellApp, paneNode, rowNode, seedLayout, threadTab } from "./shell";
import { PRS_TAB, SLUG } from "./shell-pages";
import { diffTab } from "./shell-surfaces";

/**
 * How fast the Diff tabs are drawn by the app's own view and by the Diff Viewer, the page that is
 * to draw them: a first open, a return to the tab, a file of 5,000 changed lines and a comparison of
 * 500 files, for a checkout, and the first open and the return for a pull request. Opt-in, with
 * MEASURE=<file.csv>: it takes minutes, and its numbers are for a pull request's body, not a pass.
 *
 * The same production build, the same mock daemon and the same WebKit for both, so that what
 * differs is the view: the mock answers in no time, so a number here is the frontend's alone. A
 * page runs in an iframe where the window has a WKWebView (page-port.ts).
 *
 * A page's first open costs here what it does not in the window: its 40-odd module and CSS files
 * come through Playwright's routes, about 500 ms, where the window hands them over from memory in
 * about 40. So compare a page with itself between two runs here, and take the window
 * (`make gui-drive`) for how it stands against the original.
 *
 * Each case: WARM runs left out, then RUNS. Times are wall-clock milliseconds from the action in
 * the window to the first animation frame in which the document that draws the view shows it.
 */

const RUNS = Number(process.env.MEASURE_RUNS ?? 10);
const WARM = 2;
const DV = bundledPlugin("diff-viewer");
const OUT = process.env.MEASURE ?? "";

test.skip(!OUT, "MEASURE=<file.csv>");
test.describe.configure({ mode: "serial" });
test.setTimeout(20 * 60_000);

type Provider = "original" | "page";
const rows: string[] = ["case,provider,unit,samples"];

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
    // A row of the list of changed files: the original's, or the page's.
    list: () => {
      const row = document.querySelector('[data-testid="diff-file-rows"] [data-nav-key], [role="listbox"][aria-label="Changed files"] [role="option"]');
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
  const handle = await page.waitForSelector('[data-testid="native-page"]:not([style*="width: 0px"])');
  const frame = await handle.contentFrame();
  if (!frame) throw new Error("no page");
  return frame;
}

/** When `name` first holds in the document that draws the view, in Date.now() terms. */
async function when(page: Page, provider: Provider, name: "code" | "list"): Promise<number> {
  const doc = provider === "page" ? await pageFrame(page) : page.mainFrame();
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

function record(name: string, provider: Provider, samples: number[]) {
  rows.push(`${name},${provider},ms,${samples.join(" ")}`);
  console.log(`${name.padEnd(28)} ${provider.padEnd(9)} median ${quantile(samples, 0.5).toFixed(0).padStart(5)}  p95 ${quantile(samples, 0.95).toFixed(0).padStart(5)} ms`);
}

async function setUp(page: Page, provider: Provider) {
  await resetMock();
  await page.addInitScript(RECORDER);
  if (provider === "page") {
    await devPlugin("/Users/dev/src/diff-viewer", DV);
    await mockPost("settings/external?plugins.diff_view=plugin.diff-viewer.diff");
    await nativePages(page);
  }
}

/** The window again, with the thread alone and the layout the mock was seeded with. */
async function freshWindow(page: Page) {
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-1")])]), "p-1");
  await openShellApp(page);
  await expect.poll(() => page.evaluate(`__cfModule("/src/stores/commands.ts").then((m) => m.useCommandsStore.getState().contextKey !== null)`)).toBe(true);
}

/** `samples` of: a fresh window, then diff.open of `args` until `name` shows. */
async function opens(page: Page, provider: Provider, args: Record<string, unknown>, name: "code" | "list"): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < WARM + RUNS; i++) {
    await freshWindow(page);
    const at = await act(page, command("diff.open", args));
    const shown = await when(page, provider, name);
    if (i >= WARM) out.push(shown - at);
  }
  return out;
}

/** A pane with the Diff tab and the Pull Requests page: from the page to the tab, until its code shows. */
async function returns(page: Page, provider: Provider, tab: Record<string, unknown>, kind: string): Promise<number[]> {
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-1")]), paneNode("p-2", [tab, PRS_TAB], String(tab.id))], [0.5, 0.5]), "p-2");
  await openShellApp(page);
  await when(page, provider, "code");
  const click = (k: string) => act(page, `document.querySelector('[data-testid="shell-tab"][data-kind="${k}"] [role="tab"]').click()`);
  const out: number[] = [];
  for (let i = 0; i < WARM + RUNS; i++) {
    await click("prs");
    await expect(page.locator('[data-testid="shell-tab"][data-kind="prs"][data-active]')).toBeVisible();
    // Long enough for the window to settle and the page to be put away.
    await page.waitForTimeout(400);
    const at = await click(kind);
    const shown = await when(page, provider, "code");
    if (i >= WARM) out.push(shown - at);
  }
  return out;
}

const LONG = `${CF}/generated/long.ts`;
const longText = Array.from({ length: 5000 }, (_, i) => `export const line${String(i + 1)} = ${String(i + 1)}; // a line of a file of five thousand`).join("\n");

for (const provider of ["original", "page"] as const) {
  test(`checkout: ${provider}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setUp(page, provider);
    record("first open", provider, await opens(page, provider, { path: `${CF}/README.md` }, "code"));
    record("return to the tab", provider, await returns(page, provider, { ...diffTab("s-1"), id: "t-diff" }, "diff"));
    // As a body: the text is too long for the address.
    expect((await fetch(`${mockUrl}/__mock/fs/write?path=${encodeURIComponent(LONG)}`, { method: "POST", body: longText })).ok).toBe(true);
    record("5,000 changed lines", provider, await opens(page, provider, { path: LONG }, "code"));
    await mockPost("compare/files?count=500");
    record("500 files: the list", provider, await opens(page, provider, {}, "list"));
  });

  test(`pull request: ${provider}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setUp(page, provider);
    // #142: the mock's #145 has no head commit for a page's read.
    record("pr: first open", provider, await opens(page, provider, { repo: SLUG, number: 142 }, "code"));
    record("pr: return to the tab", provider, await returns(page, provider, { id: "t-prd", kind: "prdiff", title: "Diff #142", params: { slug: SLUG, number: "142" } }, "prdiff"));
  });
}

test.afterAll(() => {
  if (OUT && rows.length > 1) writeFileSync(OUT, `${rows.join("\n")}\n`);
});
