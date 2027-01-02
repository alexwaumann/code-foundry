import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { invokeAs, mockPost, resetMock } from "./fixtures";
import { nativePages } from "./page-port";
import { pageIn } from "./prPages";
import { navRow, openProjectsPage, pageSection, projectsTab } from "./projectsPages";
import { openLayout, PRS_TAB } from "./shell-pages";
import { layoutState, paneNode } from "./shell";

/**
 * The Projects tab's three views in the whole app: each drawn by the plugin chosen for it, the
 * others by the built-in; one document across a move between two that one plugin draws, never
 * covered; and between plugins, the view before standing in until the next has drawn, with two
 * documents at most. Which view the params name is ProjectsTab.test.tsx's, what the next page
 * waits for FamilyCarry.test.tsx's, the document's hand-over PluginPageBody.test.tsx's, and how
 * long a page stands in and waits NativePage.family.test.tsx's.
 */

const DIR = "/Users/dev/src/other-projects";
const MANIFEST = JSON.stringify({
  name: "other-projects",
  displayName: "Other Projects",
  version: "0.1.0",
  protocol: 2,
  surfaces: [
    { id: "overview", title: "Overview", icon: "folders", scope: "global", provides: "projects", entry: "ui/index.html" },
    { id: "project", title: "Project", icon: "folder", scope: "project", provides: "project", entry: "ui/index.html" },
    { id: "workspace", title: "Workspace", icon: "layers", scope: "workspace", provides: "workspace", entry: "ui/index.html" },
  ],
});
// Each page names the target it is of.
const PAGE = `<p id="who"></p><script>
  cfView.subscribe(({ instance }) => { document.getElementById("who").textContent = instance; });
</script>`;

test.beforeEach(async () => {
  await resetMock();
});

/** The page in pane p-1: the plugin's, with the target it names, or the built-in's section. */
async function drawnBy(page: Page): Promise<string> {
  const frame = await pageIn(page, "p-1");
  const who = frame.locator("#who");
  const section = frame.locator("section[aria-label]").first();
  await expect(who.or(section)).toBeVisible();
  return (await who.count()) ? `plugin ${await who.textContent() ?? ""}` : `built-in ${await section.getAttribute("aria-label") ?? ""}`;
}
const params = async () => {
  const root = (await layoutState()).spaces[0]?.root;
  return root?.t === "pane" ? root.tabs.find((t) => t.kind === "projects")?.params ?? {} : null;
};

test("each view drawn by the plugin chosen for it alone; turned off, the built-in draws all three again", async ({ page }) => {
  await devPlugin(DIR, { "ui/index.html": PAGE, "plugin.json": MANIFEST });
  const shop = (await mockPost("workspace?name=shop&projects=repo-gp,repo-cf")) as { id: string };
  await mockPost("settings/external?plugins.project_view=plugin.other-projects.project");
  await nativePages(page);
  await openLayout(page, paneNode("p-1", [projectsTab()]), "p-1");
  await expect.poll(() => drawnBy(page)).toBe("built-in Projects");
  const go = async (name: string, args: Record<string, string>) => { expect((await invokeAs("", name, args)).ok).toBe(true); };
  await go("project.open", { project: "repo-cf" });
  await expect.poll(() => drawnBy(page)).toBe("plugin other-projects/project/project:repo-cf");
  await go("workspace.open", { workspace: shop.id });
  await expect.poll(() => drawnBy(page)).toBe("built-in shop");
  await mockPost("settings/external?plugins.project_view=plugin.other-projects.project&plugins.workspace_view=plugin.other-projects.workspace");
  await expect.poll(() => drawnBy(page)).toBe(`plugin other-projects/workspace/workspace:${shop.id}`);
  await go("project.open", {});
  await expect.poll(() => drawnBy(page)).toBe("built-in Projects");
  await expect.poll(params).toEqual({});
  // Off: the choices of that plugin go, in all three settings, and nothing else does.
  await go("project.open", { project: "repo-cf" });
  await expect.poll(() => drawnBy(page)).toBe("plugin other-projects/project/project:repo-cf");
  expect((await invokeAs("", "plugin.enable", { plugin: "other-projects", enabled: "false" })).ok).toBe(true);
  await expect.poll(() => drawnBy(page)).toBe("built-in code-foundry");
});

test("the built-in draws the overview and both pages in one document, never covered, a view's watch held back or not", async ({ page }) => {
  const pages = await nativePages(page);
  const shop = (await mockPost("workspace?name=shop&projects=repo-gp,repo-cf")) as { id: string };
  const frame = await openProjectsPage(page);
  const documents = await pages.documents();
  // Each page's first watch answers later than a second: past what the page before waited once (500
  // ms) and stood in after that (500 ms), within what it waits now (FamilyCarry's CARRY_MS).
  await mockPost("plugin/open-delay?name=projects&ms=1100");
  // Once a frame from here: whether the app covers the page in pane p-1, or shows its opening bars
  // in the page's place.
  await page.evaluate(() => {
    const w = window as unknown as { covered: number };
    w.covered = 0;
    const look = () => {
      if (document.querySelector('[data-pane-id="p-1"] :is([data-page-cover], [data-page-opening])')) w.covered++;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  for (let i = 0; i < 2; i++) {
    const project = navRow(frame, "p:repo-cf");
    await project.click();
    // The press shows at once, in the view before, while the next one's watch is held back.
    await expect(project).toHaveAttribute("aria-selected", "true");
    await expect(pageSection(frame, "code-foundry")).toBeVisible();
    await frame.locator(".crumb").click();
    await expect(pageSection(frame, "Projects")).toBeVisible();
    await navRow(frame, `ws:${shop.id}`).click();
    await expect(pageSection(frame, "shop")).toBeVisible();
    await frame.locator(".crumb").click();
    await expect(pageSection(frame, "Projects")).toBeVisible();
  }
  expect(await pages.documents()).toBe(documents);
  expect(await page.evaluate(() => (window as unknown as { covered: number }).covered)).toBe(0);
});

/** A plugin of one view of the family, whose page names the target it is of. */
const onePlugin = (name: string, surface: "project" | "workspace", page = PAGE) => devPlugin(`/Users/dev/src/${name}`, {
  "ui/index.html": page,
  "plugin.json": JSON.stringify({
    name, displayName: name, version: "0.1.0", protocol: 2,
    surfaces: [{ id: surface, title: surface, icon: "folder", scope: surface, provides: surface, entry: "ui/index.html" }],
  }),
});

test("three plugins, a view each: a page drawn or standing in every frame, the press and the app's keys at once, two documents at most", async ({ page }) => {
  await onePlugin("alt-project", "project");
  await onePlugin("alt-workspace", "workspace");
  const shop = (await mockPost("workspace?name=shop&projects=repo-gp,repo-cf")) as { id: string };
  await mockPost("settings/external?plugins.project_view=plugin.alt-project.project&plugins.workspace_view=plugin.alt-workspace.workspace");
  // Slower than a page of another tab stands in (150 ms), not than one of the family (500 ms).
  await mockPost("plugin/open-delay?name=alt-project&ms=350");
  await mockPost("plugin/open-delay?name=alt-workspace&ms=350");
  await nativePages(page);
  // The Pull Requests tab first, so that view.back has somewhere to go.
  await openLayout(page, paneNode("p-1", [PRS_TAB, projectsTab()]), "p-1");
  await page.locator('[data-testid="shell-tab"][data-kind="projects"]').click();
  await expect.poll(() => drawnBy(page)).toBe("built-in Projects");
  // Once a frame from here: whether pane p-1 shows a page, drawn or standing in, and how many of
  // the Projects tab's documents there are (the spare has no name, Pull Requests its own). A page
  // is seen when its frame is laid out at a size and not held behind another (opacity 0), and the
  // app neither covers it nor shows its opening bars there. Under a layer (the palette closing) it is
  // laid out blocked, below the app's window, and seen through it all the same. A page stands in
  // for 500 ms at most, so a busy machine may open the next one later: the frames after a stand-in
  // that ran its whole time are blank by design, and are not counted.
  await page.evaluate(() => {
    const w = window as unknown as { blank: number; most: number };
    w.blank = 0;
    w.most = 0;
    let since: number | undefined;
    let outlived = false;
    const look = () => {
      const pane = document.querySelector<HTMLElement>('[data-pane-id="p-1"]');
      const all = [...document.querySelectorAll<HTMLIFrameElement>('iframe[data-testid="native-page"]')];
      const frames = all.filter((f) => !["", "Pull Requests"].includes(f.getAttribute("aria-label") ?? ""));
      const drawn = all.some((f) => f.offsetWidth > 0 && f.style.opacity !== "0") && !pane?.querySelector("[data-page-cover], [data-page-opening]");
      const standing = !!pane?.hasAttribute("data-page-standing");
      if (standing) since ??= performance.now();
      else if (since !== undefined) { outlived = performance.now() - since >= 450; since = undefined; }
      if (drawn) outlived = false;
      if (pane && !drawn && !standing && !outlived) w.blank++;
      w.most = Math.max(w.most, frames.length);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  const standing = page.locator('[data-pane-id="p-1"][data-page-standing]');
  // The overview's own frame, which pane-page no longer names once it stands in.
  const index = await (await page.locator("pane-page=p-1").elementHandle()).contentFrame();
  if (!index) throw new Error("no overview frame");
  const row = index.locator("#nav-p_repo-cf");
  await row.click();
  // The pressed row shows in the page that stands in.
  await expect(standing).toBeVisible();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => drawnBy(page)).toBe("plugin alt-project/project/project:repo-cf");
  await expect(standing).toHaveCount(0);
  // Back to the overview: its document waited, and draws at once.
  expect((await invokeAs("", "project.open", {})).ok).toBe(true);
  await expect.poll(() => drawnBy(page)).toBe("built-in Projects");
  // What it watches goes on in the body that took it back: a project added now shows.
  await mockPost(`fs/write?path=${encodeURIComponent("/Users/dev/src/back-one/README.md")}&text=back`);
  expect((await invokeAs("", "project.add", { path: "/Users/dev/src/back-one" })).ok).toBe(true);
  await expect(index.locator('[id^="nav-p_"]', { hasText: "back-one" })).toBeVisible();
  // The app's keys while a page stands in: the palette, and back to the tab before.
  await navRow(await pageIn(page, "p-1"), `ws:${shop.id}`).click();
  await expect(standing).toBeVisible();
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("palette")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("palette")).toHaveCount(0);
  await expect.poll(() => drawnBy(page)).toBe(`plugin alt-workspace/workspace/workspace:${shop.id}`);
  await page.keyboard.press("Meta+BracketLeft");
  await expect(page.locator('[data-testid="shell-tab"][data-kind="prs"][data-active]')).toBeVisible();
  await page.keyboard.press("Meta+BracketRight");
  await expect(page.locator('[data-testid="shell-tab"][data-kind="projects"][data-active]')).toBeVisible();
  await expect.poll(() => drawnBy(page)).toBe(`plugin alt-workspace/workspace/workspace:${shop.id}`);
  const seen = await page.evaluate(() => { const { blank, most } = window as unknown as { blank: number; most: number }; return { blank, most }; });
  expect(seen.blank).toBe(0);
  expect(seen.most).toBeLessThanOrEqual(2);
  // The overview's document waits for a move back, but not past its tab.
  const named = page.locator('iframe[data-testid="native-page"]:not([aria-label=""]):not([aria-label="Pull Requests"])');
  await expect(named).toHaveCount(2);
  await page.locator('[data-testid="shell-tab"][data-kind="projects"]').click({ button: "middle" });
  await expect(page.locator('[data-testid="shell-tab"][data-kind="projects"]')).toHaveCount(0);
  await expect(named).toHaveCount(0);
});

test("a plugin's kept document taken back for another target: the page before stands in until it has drawn, its old page never shows", async ({ page }) => {
  // A page slow to draw a target it is given after its first: it shows the target before for 700
  // ms, and its word that it drew comes later still. In a browser its thread is the app's, so it is
  // made slow by waiting, and its word is held back on the way to the app.
  await onePlugin("alt-project", "project", `<p id="who"></p><script>
    let last = "";
    cfView.subscribe(({ instance }) => {
      const show = () => { document.getElementById("who").textContent = instance; };
      if (last && instance !== last) setTimeout(show, 700);
      else show();
      last = instance;
    });
  </script>`);
  await page.addInitScript(() => {
    const w = window as unknown as { holdDrawn?: boolean };
    window.addEventListener("message", (e: MessageEvent<{ json?: unknown } | null>) => {
      if (!w.holdDrawn || !e.isTrusted || typeof e.data?.json !== "string" || !e.data.json.includes('"cf:view:drawn"')) return;
      e.stopImmediatePropagation();
      setTimeout(() => { window.dispatchEvent(new MessageEvent("message", { data: e.data, source: e.source })); }, 800);
    }, true);
  });
  await onePlugin("alt-workspace", "workspace");
  const shop = (await mockPost("workspace?name=shop&projects=repo-gp,repo-cf")) as { id: string };
  await mockPost("settings/external?plugins.project_view=plugin.alt-project.project&plugins.workspace_view=plugin.alt-workspace.workspace");
  await nativePages(page);
  await openLayout(page, paneNode("p-1", [projectsTab()]), "p-1");
  await expect.poll(() => drawnBy(page)).toBe("built-in Projects");
  const go = async (name: string, args: Record<string, string>) => { expect((await invokeAs("", name, args)).ok).toBe(true); };
  await go("project.open", { project: "repo-cf" });
  await expect.poll(() => drawnBy(page)).toBe("plugin alt-project/project/project:repo-cf");
  await go("workspace.open", { workspace: shop.id });
  await expect.poll(() => drawnBy(page)).toBe(`plugin alt-workspace/workspace/workspace:${shop.id}`);
  // Once a frame from here: whether alt-project's document is seen in pane p-1 before it has drawn
  // the next project. It is seen when laid out at a size, not held behind the page that stands in,
  // and not under the app's cover; it has not drawn while its place in the app is blocked.
  await page.evaluate(() => {
    const w = window as unknown as { old: number; holdDrawn: boolean };
    w.old = 0;
    w.holdDrawn = true;
    const look = () => {
      const pane = document.querySelector('[data-pane-id="p-1"]');
      const frame = document.querySelector<HTMLIFrameElement>('iframe[data-testid="native-page"][aria-label="alt-project"]');
      const seen = !!frame && frame.offsetWidth > 0 && frame.style.opacity !== "0" && !pane?.querySelector("[data-page-cover]");
      if (seen && pane?.querySelector('[data-native-page="blocked"]')) w.old++;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await go("project.open", { project: "repo-gp" });
  await expect.poll(() => drawnBy(page)).toBe("plugin alt-project/project/project:repo-gp");
  expect(await page.evaluate(() => (window as unknown as { old: number }).old)).toBe(0);
});

test("Add project in the overview, answered more than a minute after the click: the tab goes to the new project's page", async ({ page }) => {
  // The answer in the app's dialog is as good as a click (pageGesture.ts), so the page may still
  // move the tab with project.open then, though the click's own minute is over.
  await mockPost(`fs/write?path=${encodeURIComponent("/Users/dev/src/late-one/README.md")}&text=late`);
  // The window's clock, which the click's minute is counted on, can be put forward. Playwright's
  // page.clock fakes the frames and timers too, which the page's press relay runs on.
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const real = performance.now.bind(performance);
    let ahead = 0;
    performance.now = () => real() + ahead;
    (window as unknown as { later: (ms: number) => void }).later = (ms) => { ahead += ms; };
  });
  await nativePages(page);
  await openLayout(page, paneNode("p-1", [projectsTab()]), "p-1");
  await expect.poll(() => drawnBy(page)).toBe("built-in Projects");
  const frame = await pageIn(page, "p-1");
  await frame.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByTestId("add-project-dialog")).toBeVisible();
  await page.getByTestId("add-project-local-input").fill("src/late-one");
  await page.evaluate(() => { (window as unknown as { later: (ms: number) => void }).later(70_000); });
  await page.getByTestId("add-project-local-submit").click();
  await expect(page.getByTestId("add-project-dialog")).toHaveCount(0);
  await expect.poll(() => drawnBy(page)).toBe("built-in late-one");
  await expect.poll(params).toMatchObject({ project: expect.any(String) });
});
