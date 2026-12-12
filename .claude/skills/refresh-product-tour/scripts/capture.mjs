import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { webkit } from "@playwright/test";
import { preview } from "vite";
import { seed, startSearch, prompt, dashboard, pluginPrompt, question } from "./scenes.mjs";
import { installPlugin, pagePort } from "./plugin.mjs";
import { CheckRollupState } from "./src/gen/codefoundry/v1/gh_pb.ts";

const out = process.argv[2];
const groups = process.argv.slice(3);
const animated = new Set(["reproduce", "repair", "push", "board-read", "board-write", "plugin-build"]);
const vite = await preview({ build: { outDir: "dist-e2e" }, preview: { port: 0, host: "127.0.0.1", open: false } });
const vitePort = String(vite.httpServer.address().port);
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = String(probe.address().port);
probe.close();
Object.assign(process.env, { MOCK_PORT: port, MOCK_DEV_ORIGINS: vitePort, MOCK_TOKEN: "e2e-token" });
const { world: w, server } = await import("./mock/server.ts");
if (!server.listening) await once(server, "listening");
Object.assign(process.env, { E2E_MOCK_PORT: String(server.address().port), E2E_VITE_PORT: vitePort, TEST_PARALLEL_INDEX: "0" });
const { openApp, openWorkspacePage, invokeAs } = await import("./e2e/fixtures.ts");
const { paneNode, rowNode, threadTab, seedLayout } = await import("./e2e/shell.ts");
const browser = await webkit.launch();
let page;
const test = id => page.getByTestId(id);
const visible = async text => page.getByText(text, { exact: false }).first().waitFor();
const pr = (n, thread = "lead") => ({
  id: "t-pr-" + n, kind: "pullrequest", thread, title: "#" + n,
  params: { slug: "demo/activity-" + (n === 86 ? "api" : "web"), number: String(n) },
});

async function open(scene, tabs = [], active) {
  await page?.close();
  const workspace = seed(w, scene);
  const thread = w.threads.has("lead") ? "lead" : "format";
  if (scene !== "projects") {
    const left = paneNode("p-left", [threadTab(thread)]);
    const right = paneNode("p-right", tabs, active);
    // PRs use the tour's 782px divider, workers the 760px divider.
    const sizes = tabs.some(t => t.kind === "pullrequest") ? [.522, .478] : undefined;
    await seedLayout(tabs.length ? rowNode([left, right], sizes) : left, tabs.length ? "p-right" : "p-left");
  }
  page = await browser.newPage({ baseURL: "http://127.0.0.1:" + vitePort, viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2, colorScheme: "dark", locale: "en-US", timezoneId: "America/Chicago" });
  page.setDefaultTimeout(6000);
  await page.route("**/*", r => {
    const { hostname } = new URL(r.request().url());
    return hostname === "127.0.0.1" || hostname.endsWith(".localhost") ? r.continue() : r.abort();
  });
  if (scene === "plugin-ready") {
    installPlugin(w.plugins);
    await page.addInitScript(pagePort);
  }
  await openApp(page);
  if (workspace) return openWorkspacePage(page, workspace);
  await visible(thread === "lead" ? "Add CSV downloads" : "Use the posted date");
  if (tabs.some(t => t.kind === "pullrequest")) await test("pr-surface").waitFor();
}

// Save control bounds separately. The generated overlays show the *old* target
// positions, so a shifted control can be measured without guessing from a PNG.
async function measure(path) {
  const boxes = [];
  for (const frame of page.frames()) {
    const offset = frame === page.mainFrame() ? { x: 0, y: 0 } : await (await frame.frameElement()).boundingBox();
    if (!offset) continue;
    boxes.push(...await frame.locator("button, a, summary, input, [role=menuitem], [role=button], [role=option], [data-thread], [data-testid=thread-pane], [contenteditable=true]").evaluateAll((els, offset) => {
      return els.flatMap(el => {
        const { x,y,width,height } = el.getBoundingClientRect();
        const label = el.getAttribute("aria-label") || el.innerText || el.dataset.testid;
        if (!width || !height || !label) return [];
        return [[label.trim().replace(/\s+/g, " ").slice(0, 90), ...[x+offset.x, y+offset.y, width, height].map(Math.round)]];
      });
    }, offset));
  }
  writeFileSync(path + ".jsonl", boxes.map(row => JSON.stringify(row)).join("\n") + "\n");
}

async function shot(name, text) {
  console.log(name);
  if (text) await visible(text);
  await page.mouse.move(1, 1);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  // Let the pane entrance, the virtual list and automatic scrolling settle.
  await page.waitForTimeout(520);
  const path = out + "/" + name;
  await measure(path);
  await page.screenshot({ path: path + ".png", caret: "hide" });
  if (animated.has(name)) {
    // Keep the source frames so moved indicators can be recropped without a new take.
    const start = performance.now();
    for (let i = 1; i < 36; i++) {
      await page.waitForTimeout(Math.max(0, start + i * 1000 / 6 - performance.now()));
      await page.screenshot({ path: path + "-" + i + ".png", caret: "hide" });
    }
  }
}

async function lead() {
  await open("projects");
  await test("shell-fullscreen").click();
  await shot("projects", "Instructions and skills");
  await test("sidebar-new-thread").click();
  await test("palette").waitFor();
  await page.keyboard.press("ArrowDown");
  await shot("picker", "Activity");
  await test("palette").getByText("Activity", { exact: true }).first().click();
  await test("composer-input").fill(prompt);
  await shot("workspace", prompt);
  for (const [scene, prefix] of [["work", "live"], ["lead", "thread"]]) {
    await open(scene);
    await test("thread-workers").waitFor();
    if (scene === "lead") await test("ti-previous").click();
    await shot(scene, scene === "work" ? "I started two threads" : "Both threads finished");
    for (const id of ["api", "web"]) {
      await open(scene, [threadTab(id)]);
      await shot(prefix + "-" + id, scene === "work" ? (id === "web" ? "The button is in place" : "I’ve added") : "tests passed");
    }
  }
  for (const [n, name] of [[86, "review-api"], [142, "review-web"]]) {
    await open("lead", [pr(86), pr(142)], "t-pr-" + n);
    await shot(name, n === 86 ? "Export transactions by date range" : "Add the CSV download button");
  }
}

async function openDashboard(scene) {
  await open(scene);
  const path = "/Users/dev/.code-foundry/pages/lead/rollout.html";
  w.files.write(path, readFileSync("./rollout.html", "utf8"));
  w.pages.script(path, { owner: "lead", how: "written", consent: "allowed", unavailable: null, at: null });
  const result = await invokeAs("lead", "view.panel.page", { path, title: "CSV rollout" });
  assert(result.ok, result.message);
  return page.frameLocator('[data-testid="file-html-frame"]');
}

async function board() {
  await open("board-prompt");
  await test("composer-input").fill(dashboard);
  await shot("board-prompt", dashboard);
  for (const name of ["board-read", "board-write"]) {
    await open(name);
    await shot(name, name === "board-read" ? "I found both" : "The API needs a reviewer");
  }
  const panel = await openDashboard("board");
  await panel.getByText("11 / 12").waitFor();
  await panel.getByText("1 / 2").waitFor();
  await shot("board");
  await panel.getByText("Needs review", { exact: true }).click();
  await panel.getByText("activity-web #142").waitFor({ state: "hidden" });
  await shot("board-filter");
  await panel.locator("summary").click();
  await panel.getByText("feat/export-api → main").waitFor();
  await shot("board-detail");
  const api = w.gh.dashboard.authored.find(p => p.number === 86);
  Object.assign(api.checks, { state: CheckRollupState.SUCCESS, passed: 6, pending: 0 });
  w.gh.dashboardChanged();
  await panel.getByText("12 / 12").waitFor();
  await shot("board-done");
  await panel.getByText("All PRs").click();
  await panel.getByText("activity-web #142").waitFor();
  await shot("board-all");
}

async function plugin() {
  for (const name of ["plugin-prompt", "plugin-build", "plugin-ready"]) {
    const board = await openDashboard(name);
    await board.getByText("12 / 12").waitFor();
    await board.locator("summary").first().click();
    if (name === "plugin-prompt") await test("composer-input").fill(pluginPrompt);
    await shot(name, name === "plugin-ready" ? "CSV diff is ready" : name === "plugin-build" ? "two ways to compare" : pluginPrompt);
  }
  await test("pane-plus").last().click();
  const item = test("pane-plus-menu").locator('[data-kind="plugin.csv-diff.compare"]');
  await item.waitFor();
  await shot("plugin-menu");
  await item.click();
  const app = page.frameLocator('[data-testid="plugin-document"] iframe');
  await app.getByText("Try sample exports").waitFor();
  await shot("plugin-open");
  await app.getByText("Try sample exports").click();
  await shot("plugin-inputs");
  await app.getByText("Compare", { exact:true }).click();
  await app.getByText("38 of 38").waitFor();
  await shot("plugin-rows");
  await app.getByText("Transaction ID").click();
  await app.getByText("1 of 38").waitFor();
  await shot("plugin-match");
  await app.getByText("TX-013").click();
  await app.getByText("May 7").waitFor();
  await shot("plugin-detail");
  await app.getByText("Row number").click();
  await app.getByText("38 of 38").waitFor();
  await app.getByText("Edit inputs").click();
  await app.getByText("Try sample exports").waitFor();
}

async function checks() {
  await open("pr");
  await shot("pr-entry", "Use posted dates");
  for (const scene of ["pr", "reproduce", "repair", "push", "checking", "request", "fixed"]) {
    await open(scene, [pr(145, "format")]);
    if (["pr", "reproduce", "repair", "push"].includes(scene)) {
      if (scene === "pr") await shot("pr", "All 6 checks");
      await page.getByText("All 6 checks", { exact: true }).click();
      await test("pr-check").last().waitFor();
    }
    const expected = { pr: "CSV snapshot", reproduce: "The failing row", repair: "The snapshot expects",
      push: "All ten export tests", checking: "1 check running", request: "Test date filters", fixed: "All 6 checks passed" };
    await shot(scene === "pr" ? "checks" : scene, expected[scene]);
    if (scene !== "request") continue;
    await test("pr-surface").getByText(/1 check running/).first().waitFor();
    await page.locator('[data-row-key="s:dates"]').getByTestId("thread-name").click();
    await test("needs-popup").waitFor();
    await shot("permission", "TestDateRange");
    await test("needs-recent-toggle").click();
    await shot("context", "last day");
    await test("needs-popup").getByTestId("thread-permission-allow").click();
    await test("needs-popup").waitFor({ state: "hidden" });
    await shot("approved");
  }
}

async function search() {
  await open("lead");
  await test("ti-previous").click();
  const finish = startSearch(w);
  await page.keyboard.press("Meta+Shift+F");
  await test("search-input").waitFor();
  await shot("search-open");
  await test("search-input").fill(question);
  await shot("query");
  await page.keyboard.press("Enter");
  await shot("finding", "Searching");
  finish();
  await test("agent-answer-pane").waitFor();
  await shot("answer", "13 on page two");
  for (const n of [1, 2, 3]) {
    await page.keyboard.press("ArrowDown");
    await page.locator('[data-testid="agent-hit"][data-n="' + n + '"][data-selected="true"]').waitFor();
    await shot("cite" + n, ["", "The table shows 25 transactions", "The endpoint returns every transaction", "the CSV contained all 38 rows"][n]);
  }
}

try {
  mkdirSync(out, { recursive: true });
  for (const [name, record] of Object.entries({ lead, board, plugin, checks, search })) {
    if (groups.length && !groups.includes(name)) continue;
    const marker = out + "/" + name + ".complete";
    rmSync(marker, { force: true });
    await record();
    writeFileSync(marker, "ok\n");
  }
} catch (error) {
  console.error(error);
  if (page && !page.isClosed()) {
    await page.screenshot({ path: out + "/failure.png" });
    writeFileSync(out + "/failure.txt", await page.locator("body").innerText());
  }
  process.exitCode = 1;
} finally {
  await browser.close();
  await vite.close();
  w.stop();
  process.exit(process.exitCode ?? 0);
}
