import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { bundledPlugin, devPlugin } from "./devPlugin";
import { CF, invokeAs, mockPost, mockUrl, openApp, resetMock, row } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * ⌘F in a plugin's page and in an HTML page, for what only a browser shows: the keyboard between the page and the
 * app's bar, scrolling to a match and its mark, and a search in all of a list that draws some of it. What counts
 * as a match is src/components/plugin/pageFind.test.ts's, which page a key goes to
 * src/components/plugin/usePageFind.test.tsx's. SHOTS=<dir> saves a plain page, an HTML page and both bundled
 * viewers in both schemes.
 */
const manifest = (name: string, surface: object) => JSON.stringify({
  name, displayName: name, version: "0.1.0", protocol: 2, surfaces: [{ id: "main", title: "Page", scope: "file", provides: "file", entry: "ui/index.html", ...surface }],
});

const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]:not([style*="width: 0px"])');
const field = (page: Page) => page.getByTestId("page-find-input");
const count = (page: Page) => page.getByTestId("page-find-count");
const htmlPage = (page: Page) => page.frameLocator('[data-testid="file-html-frame"]');
const inPage = <T>(page: Page, run: () => T, at = viewer(page)) => at.locator("body").evaluate(run);

/** The current match: its text, what is around it, and whether all that scrolls has it in view. */
const current = (page: Page, at = viewer(page)) => inPage(page, () => {
  const [range] = [...(CSS.highlights.get("cf-page-find-current") ?? [])] as Range[];
  if (!range) return null;
  const rect = range.getBoundingClientRect();
  const text = range.startContainer.parentElement?.closest("[data-line], p, li, td")?.textContent.trim();
  let hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return { match: range.toString(), text, seen: !!hit && (hit.contains(range.startContainer) || range.startContainer.contains(hit)) };
}, at);

async function openFile(page: Page, dir: string, files: Record<string, string>, path: string) {
  const name = dir.split("/").at(-1) ?? "";
  await mockPost("thread?state=idle"); // s-r1, in the project
  await devPlugin(dir, files);
  await mockPost(`settings/external?plugins.file_view=plugin.${name}.${(JSON.parse(files["plugin.json"] ?? "{}") as { surfaces: { id: string }[] }).surfaces[0]?.id ?? ""}`);
  await nativePages(page);
  await openApp(page);
  await row(page, "s:s-r1").click();
  expect(await invokeAs("s-r1", "file.open", { path })).toMatchObject({ ok: true });
  // The page draws before the app has given it its target and its keys.
  await expect(page.locator('[data-native-page="ready"]')).toHaveCount(1);
}

/** A file too long for a query. */
async function writeFile(path: string, text: string) {
  const res = await fetch(`${mockUrl}/__mock/fs/write?path=${encodeURIComponent(path)}`, { method: "POST", body: text });
  expect(res.ok).toBe(true);
}


const PLAIN = `<style>body { margin: 12px } header { position: sticky; top: 0; height: 60px; background: var(--cf-surface-raised) } .box { height: 200px; overflow: auto } .wide { width: 300px; overflow: auto; white-space: nowrap }</style>
<header>Orders</header><button id="start" tabindex="0">Start</button><p>A lynx at the top</p>
<div style="height:2000px"></div><div class="box"><div style="height:1500px"></div><p>A lynx in a box</p></div>
<div style="height:1500px"></div><p class="wide">${"word ".repeat(200)}A lynx far to the right</p>
<div style="height:1500px"></div><p>The last lynx</p>
<script>
  // A page that wants the keys for itself, in every way there is.
  window.heard = [];
  for (const target of [window, document]) for (const capture of [true, false]) target.addEventListener("keydown", (e) => {
    if (e.metaKey && (e.key === "f" || e.key === "g")) { heard.push(e.key); e.preventDefault(); e.stopImmediatePropagation(); }
  }, capture);
</script>`;

test.beforeEach(async () => { await resetMock(); });

test("the app's bar finds in a page that does nothing for it, and gives the keyboard back", async ({ page }) => {
  await openFile(page, "/Users/dev/src/plain", { "ui/index.html": PLAIN, "plugin.json": manifest("plain", {}) }, `${CF}/src/app.ts`);
  await viewer(page).locator("#start").click();
  await page.keyboard.press("Meta+f");
  await expect(field(page)).toBeFocused();
  const height = (await page.getByTestId("native-page").last().boundingBox())?.height;
  await page.keyboard.type("lynx");
  await expect(count(page)).toHaveText("1 of 4");
  for (const [n, text] of [[2, "A lynx in a box"], [3, /A lynx far to the right$/], [4, "The last lynx"], [1, "A lynx at the top"]] as const) {
    await page.keyboard.press("Enter");
    await expect(count(page)).toHaveText(`${String(n)} of 4`);
    await expect.poll(() => current(page)).toMatchObject({ match: "lynx", text: typeof text === "string" ? text : expect.stringMatching(text), seen: true });
  }
  await page.keyboard.press("Shift+Enter");
  await expect.poll(() => current(page)).toMatchObject({ text: "The last lynx", seen: true });
  await page.keyboard.press("Escape");
  await expect(field(page)).toHaveCount(0);
  // The keyboard is in the page, the match is selected, and the page has its room back. (What had
  // the focus in the page is not checked: an iframe forgets it as the focus leaves, a web view does not.)
  await expect.poll(() => inPage(page, () => [document.hasFocus(), String(getSelection()), CSS.highlights.size])).toEqual([true, "lynx", 0]);
  await expect.poll(async () => (await page.getByTestId("native-page").last().boundingBox())?.height).toBeGreaterThan(height ?? Infinity);
  // The step keys open the bar, and once it is open leave the keyboard in the page.
  await page.keyboard.press("Meta+g");
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("lynx");
  await expect(count(page)).toHaveText("4 of 4");
  await viewer(page).locator("header").click();
  await page.keyboard.press("Meta+g");
  await expect(count(page)).toHaveText("1 of 4");
  await expect(field(page)).not.toBeFocused();
  await page.keyboard.press("Meta+Shift+g");
  await expect(count(page)).toHaveText("4 of 4");
  expect(await inPage(page, () => (window as unknown as { heard: string[] }).heard)).toEqual([]);
});

const PARTS = `<link rel="stylesheet" href="cf-sdk://v1/ui.css"><main id="root"></main><script type="module">
import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { Code, Diff, VirtualList } from "@cf/view";
const lines = (n, at, word) => Array.from({ length: n }, (_, i) => i + 1 === at ? "const " + word + " = 1" : "const line" + (i + 1) + " = 0").join("\\n") + "\\n";
const one = lines(900, 700, "lynxOne"), two = lines(900, 650, "lynxTwo");
const diff = [{ path: "a.ts", status: "modified", base: lines(600, 300, "lynxDiff"), head: lines(600, 300, "lynxDiff") .replace("line10 ", "other10 ") }];
const box = { style: { height: 260 } };
const items = Array.from({ length: 500 }, (_, i) => "row " + i);
function App() {
  const [second, setSecond] = useState(true);
  return h("div", null,
    h("p", null, "A lynx before"), h("div", box, h(Code, { name: "one.ts", text: one })),
    h("p", null, "A lynx between"), second && h("div", box, h(Code, { name: "two.ts", text: two })),
    h("button", { id: "toggle", onClick: () => setSecond(!second) }, "Toggle"), h("div", box, h(Diff, { name: "d", files: diff })),
    h(VirtualList, { label: "Rows", items, estimateSize: 20, getText: (_, i) => i === 400 ? "lynx row" : "row " + i, renderItem: (_, i) => i === 400 ? "lynx row" : "row " + i }),
    h("p", null, "A lynx after"));
}
createRoot(document.getElementById("root")).render(h(App));
</script>`;

async function openHtml(page: Page, html: string) {
  const path = `${CF}/docs/find.html`;
  await mockPost("thread?state=idle"); // s-r1, in the project
  await writeFile(path, html);
  await openApp(page);
  await row(page, "s:s-r1").click();
  expect(await invokeAs("s-r1", "file.open", { path })).toMatchObject({ ok: true });
  await expect(htmlPage(page).locator("#start")).toBeVisible();
}

test("the same bar finds in an HTML page that allows itself nothing and knows nothing of the app", async ({ page }) => {
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">`;
  await openHtml(page, `<!doctype html><html><head>${csp}<title>Orders</title></head><body>${PLAIN}</body></html>`);
  const at = htmlPage(page);
  await at.locator("#start").click();
  await page.keyboard.press("Meta+f");
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("lynx");
  await expect(count(page)).toHaveText("1 of 4");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(count(page)).toHaveText("4 of 4");
  await expect.poll(() => current(page, at)).toMatchObject({ match: "lynx", text: "The last lynx", seen: true });
  // The colours are the search's own, in a style sheet that the page's policy is not asked about.
  expect(await inPage(page, () => getComputedStyle(document.body, "::highlight(cf-page-find-current)").backgroundColor, at)).toBe("rgb(240, 165, 0)");
  await page.keyboard.press("Escape");
  await expect(field(page)).toHaveCount(0);
  await expect.poll(() => inPage(page, () => [document.hasFocus(), String(getSelection()), CSS.highlights.size], at)).toEqual([true, "lynx", 0]);
  expect(await inPage(page, () => (window as unknown as { heard: string[] }).heard, at)).toEqual([]);
});

test("several parts that draw some of what they have, and the text around them, are one search", async ({ page }) => {
  await openFile(page, "/Users/dev/src/parts", { "ui/index.html": PARTS, "plugin.json": manifest("parts", {}) }, `${CF}/src/app.ts`);
  await expect(viewer(page).locator("[data-line]").first()).toBeVisible();
  await viewer(page).locator("p").first().click();
  await page.keyboard.press("Meta+f");
  await page.keyboard.type("lynx");
  await expect(count(page)).toHaveText("1 of 7");
  const order = [/before/, /lynxOne/, /between/, /lynxTwo/, /lynxDiff/, /lynx row/, /after/];
  const at = (n: number) => expect.poll(() => current(page)).toMatchObject({ match: "lynx", text: expect.stringMatching(order[n] ?? ""), seen: true });
  await at(0);
  for (const n of [1, 2, 3, 4, 5, 6, 0]) {
    await page.keyboard.press("Enter");
    await at(n);
    await expect(count(page)).toHaveText(`${String(n + 1)} of 7`);
  }
  for (const n of [6, 5, 4, 3, 2, 1, 0]) {
    await page.keyboard.press("Shift+Enter");
    await at(n);
  }
  // A part that goes changes the count, and the match stays.
  for (let n = 0; n < 4; n++) await page.keyboard.press("Enter");
  await at(4);
  await viewer(page).locator("#toggle").evaluate((el: HTMLElement) => { el.click(); });
  await expect(count(page)).toHaveText("4 of 6");
  await viewer(page).locator("#toggle").evaluate((el: HTMLElement) => { el.click(); });
  await expect(count(page)).toHaveText("5 of 7");
});

const CODE = Array.from({ length: 1200 }, (_, i) => i === 1099 ? "  const heron = wade(1)" : i % 12 === 0 ? "}\n".trim() : `  step(${String(i)})`).join("\n");

test("the bundled file viewer finds in all of a file", async ({ page }) => {
  const path = `${CF}/src/long.ts`;
  await writeFile(path, CODE);
  await openFile(page, "/Users/dev/src/file-viewer", bundledPlugin("file-viewer"), path);
  await viewer(page).locator("[data-line='3']").click();
  await page.keyboard.press("Meta+f");
  await page.keyboard.type("heron");
  await expect(count(page)).toHaveText("1 of 1");
  await expect.poll(() => current(page)).toMatchObject({ text: "const heron = wade(1)", seen: true });
  // The keyboard goes back to the code, which it scrolls.
  await page.keyboard.press("Escape");
  await expect.poll(() => inPage(page, () => document.hasFocus() && !!document.activeElement?.closest(".cf-code-view"))).toBe(true);
});

test("a bar that opens on an earlier query brings out its match, as a typed one does", async ({ page }) => {
  const path = `${CF}/src/long.ts`;
  await writeFile(path, CODE);
  await openFile(page, "/Users/dev/src/file-viewer", bundledPlugin("file-viewer"), path);
  await viewer(page).locator("[data-line='3']").click();
  // Opened and given its query at once: the page's first query is "heron", with no empty one before it.
  await page.evaluate(`__cfModule("/src/stores/pageFind.ts").then((m) => {
    const key = m.pageFindAt(document.querySelector('[data-testid="plugin-document"]'));
    m.openPageFind(key);
    m.setPageFindQuery(key, "heron");
  })`);
  await expect(field(page)).toHaveValue("heron");
  await expect(count(page)).toHaveText("1 of 1");
  await expect.poll(() => current(page)).toMatchObject({ text: "const heron = wade(1)", seen: true });
});

test.describe("each kind that draws some of a file", () => {
  const log = Array.from({ length: 600 }, (_, i) => i === 99 ? "\u001b[31mheron\u001b[0m down" : `tick ${String(i)}`).join("\n");
  const csv = ["name,count", ...Array.from({ length: 400 }, (_, i) => i === 349 ? "heron,77" : `bird ${String(i)},0`)].join("\n");
  const json = JSON.stringify({ birds: Array.from({ length: 450 }, (_, i) => ({ id: i, ...(i === 444 && { name: "heron" }) })) });
  for (const [file, text, found] of [["run.log", log, "heron down"], ["birds.csv", csv, /heron/], ["birds.json", json, /name : "heron"/]] as const) {
    test(file, async ({ page }) => {
      const path = `${CF}/${file}`;
      await writeFile(path, text);
      await openFile(page, "/Users/dev/src/file-viewer", bundledPlugin("file-viewer"), path);
      await viewer(page).getByText(/tick 5\d\d|bird 1$|birds \[/).first().click();
      await page.keyboard.press("Meta+f");
      await page.keyboard.type("heron");
      await expect(count(page)).toHaveText("1 of 1");
      await expect.poll(() => current(page)).toMatchObject({ match: "heron", text: typeof found === "string" ? found : expect.stringMatching(found), seen: true });
    });
  }
});

test("a match under a table's row numbers is brought out", async ({ page }) => {
  const path = `${CF}/wide.csv`;
  const cells = (row: number) => Array.from({ length: 40 }, (_, c) => row === 1 && c === 20 ? "heron" : `value ${String(row)} ${String(c)}`).join(",");
  await writeFile(path, [0, 1, 2].map(cells).join("\n"));
  await openFile(page, "/Users/dev/src/file-viewer", bundledPlugin("file-viewer"), path);
  const heron = viewer(page).getByText("heron", { exact: true });
  await viewer(page).getByText("value 2 0", { exact: true }).click();
  await heron.evaluate((el) => { scrollTo(el.getBoundingClientRect().left, 0); });
  expect(await heron.evaluate((el) => el.getBoundingClientRect().left)).toBeLessThan(5);
  await page.keyboard.press("Meta+f");
  await page.keyboard.type("heron");
  await expect(count(page)).toHaveText("1 of 1");
  await expect.poll(() => current(page)).toMatchObject({ match: "heron", seen: true });
});

test("the bundled diff viewer finds in the lines that a diff leaves out", async ({ page }) => {
  await devPlugin("/Users/dev/src/diff-viewer", bundledPlugin("diff-viewer"));
  await mockPost("settings/external?plugins.diff_view=plugin.diff-viewer.diff");
  await nativePages(page);
  await openApp(page);
  await row(page, "s:s-1").click();
  expect(await invokeAs("s-1", "diff.open", { path: `${CF}/README.md` })).toMatchObject({ ok: true });
  const lines = viewer(page).locator("[data-line]");
  await expect(lines.first()).toBeVisible();
  await lines.first().click();
  await page.keyboard.press("Meta+f");
  await page.keyboard.type("window");
  await expect(count(page)).toHaveText(/^1 of [1-9]/);
  await expect.poll(() => current(page)).toMatchObject({ match: "window", seen: true });
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`page find shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.skip(!process.env.SHOTS, "SHOTS=<dir>");
    const shot = async (page: Page, name: string, query: string, at = viewer(page)) => {
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-before-${scheme}.png` });
      await page.keyboard.press("Meta+f");
      await page.keyboard.type(query);
      await expect.poll(() => current(page, at)).toMatchObject({ seen: true });
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });
    };
    test("a plain page", async ({ page }) => {
      const rows = ["Kestrel,ready,12", "Lynx,waiting,4", "Marten,ready,31", "Lynx cub,ready,2", "Otter,late,9", "Pine marten,ready,18"].map((r) => `<tr>${r.split(",").map((c) => `<td>${c}</td>`).join("")}</tr>`).join("");
      const html = `<style>body{margin:24px;font:14px system-ui;color:var(--cf-text);background:var(--cf-surface)}table{border-collapse:collapse;width:100%}td,th{padding:8px 12px;text-align:left;border-bottom:1px solid var(--cf-divider)}</style><h1>Orders</h1><p>Six orders today. The lynx ones go out first.</p><table><tr><th>Name</th><th>State</th><th>Count</th></tr>${rows}</table>`;
      await openFile(page, "/Users/dev/src/plain", { "ui/index.html": html, "plugin.json": manifest("plain", {}) }, `${CF}/src/app.ts`);
      await viewer(page).locator("h1").click();
      await shot(page, "plain", "lynx");
    });
    test("an HTML page", async ({ page }) => {
      const rows = ["Kestrel,ready,12", "Lynx,waiting,4", "Marten,ready,31", "Lynx cub,ready,2", "Otter,late,9", "Pine marten,ready,18"].map((r) => `<tr>${r.split(",").map((c) => `<td>${c}</td>`).join("")}</tr>`).join("");
      await openHtml(page, `<!doctype html><html><head><title>Orders</title><style>body{margin:24px;font:14px system-ui}table{border-collapse:collapse;width:100%}td,th{padding:8px 12px;text-align:left;border-bottom:1px solid #ddd}</style></head><body><h1 id="start">Orders</h1><p>Six orders today. The lynx ones go out first.</p><table><tr><th>Name</th><th>State</th><th>Count</th></tr>${rows}</table></body></html>`);
      await htmlPage(page).locator("h1").click();
      await shot(page, "html", "lynx", htmlPage(page));
    });
    test("the file viewer", async ({ page }) => {
      const body = readFileSync(new URL("../src/lib/threadFind.ts", import.meta.url), "utf8").slice(0, 9000);
      const path = `${CF}/src/find.ts`;
      await writeFile(path, body);
      await openFile(page, "/Users/dev/src/file-viewer", bundledPlugin("file-viewer"), path);
      await viewer(page).locator("[data-line='3']").click();
      await expect(viewer(page).locator("[data-cf-loading]")).toHaveCount(0);
      await shot(page, "file-viewer", "matchIndex");
    });
    test("the diff viewer", async ({ page }) => {
      await devPlugin("/Users/dev/src/diff-viewer", bundledPlugin("diff-viewer"));
      await mockPost("settings/external?plugins.diff_view=plugin.diff-viewer.diff");
      await nativePages(page);
      await openApp(page);
      await row(page, "s:s-1").click();
      await invokeAs("s-1", "diff.open", { path: `${CF}/README.md` });
      await viewer(page).locator("[data-line]").first().click();
      await expect(viewer(page).locator("[data-cf-loading]")).toHaveCount(0);
      await shot(page, "diff-viewer", "window");
    });
  });
}
