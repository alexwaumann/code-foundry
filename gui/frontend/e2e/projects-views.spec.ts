import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { invokeAs, mockPost, resetMock } from "./fixtures";
import { nativePages } from "./page-port";
import { pageIn } from "./prPages";
import { navRow, openProjectsPage, pageSection, projectsTab } from "./projectsPages";
import { openLayout } from "./shell-pages";
import { layoutState, paneNode } from "./shell";

/**
 * The Projects tab's three views in the whole app: each drawn by the plugin chosen for it, the
 * others by the built-in; and one document across a move between two that one plugin draws, never
 * covered. Which view the params name is ProjectsTab.test.tsx's, what the next page waits for
 * FamilyCarry.test.tsx's, and the document's hand-over PluginPageBody.test.tsx's.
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

test("the built-in draws the overview and both pages in one document, never covered", async ({ page }) => {
  const pages = await nativePages(page);
  const shop = (await mockPost("workspace?name=shop&projects=repo-gp,repo-cf")) as { id: string };
  const frame = await openProjectsPage(page);
  const documents = await pages.documents();
  // Once a frame from here: whether the app covers the page in pane p-1.
  await page.evaluate(() => {
    const w = window as unknown as { covered: number };
    w.covered = 0;
    const look = () => {
      if (document.querySelector('[data-pane-id="p-1"] [data-page-cover]')) w.covered++;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  for (let i = 0; i < 2; i++) {
    await navRow(frame, "p:repo-cf").click();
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
