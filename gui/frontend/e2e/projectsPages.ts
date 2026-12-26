import { expect, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { projectsBuiltIn } from "./fixtures";
import { nativePages } from "./page-port";
import { paneNode, type LayoutNode } from "./shell";
import { openLayout, PROJECTS_TAB } from "./shell-pages";
import { pageIn } from "./prPages";

/**
 * The Projects tab in the whole app, as the app's own plugin draws it (plugins/bundled/projects,
 * served by the mock from that folder). The mock answers its reads from the same world as the
 * window's (mock/pageReads.ts).
 */

/** Which page the tab shows: the index, a project's or a workspace's (the tab's params). */
export interface At {
  project?: string;
  workspace?: string;
}

/** The Projects tab showing `at`, its params as the app keeps them. */
export const projectsTab = (at: At = {}): Record<string, unknown> => ({ ...PROJECTS_TAB, ...(at.project || at.workspace ? { params: { ...at } } : {}) });

/** The page's section: the index is "Projects", a page its project's or workspace's name. */
export const pageSection = (frame: FrameLocator, label: string): Locator => frame.locator(`section[aria-label="${label}"]`);

/** A row on the index or a page, by its key there (`p:<id>`, `ws:<id>`, `pw:<path>`, …: the page's navId). */
export const navRow = (frame: FrameLocator, key: string): Locator => frame.locator(`#nav-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`);

/** The page's list, which has the keyboard while the page has it. */
export const pageList = (frame: FrameLocator): Locator => frame.locator("[data-focus-root]");

/** The plugin draws the Projects tab from here on; before the app opens. */
export async function chooseProjectsPlugin(page: Page): Promise<void> {
  await projectsBuiltIn();
  await nativePages(page);
}

/**
 * The app showing `root` with the plugin drawing its Projects tab, focus on `focus`: the page in
 * pane `paneId`, its list drawn.
 */
export async function openProjectsLayout(page: Page, root: LayoutNode, focus: string, paneId = focus): Promise<FrameLocator> {
  await chooseProjectsPlugin(page);
  await openLayout(page, root, focus);
  const frame = await pageIn(page, paneId);
  await expect(pageList(frame)).toBeVisible();
  return frame;
}

/** The Projects tab as the space's one tab (pane p-1), showing `at`, its rows drawn. */
export async function openProjectsPage(page: Page, at: At = {}): Promise<FrameLocator> {
  const frame = await openProjectsLayout(page, paneNode("p-1", [projectsTab(at)]), "p-1");
  await expect(pageList(frame).locator('[role="option"]').first()).toBeVisible();
  return frame;
}

/** From the index, a click on project `id`'s row: its page, drawn. */
export async function goToProject(frame: FrameLocator, id: string, name: string): Promise<void> {
  await navRow(frame, `p:${id}`).click();
  await expect(pageSection(frame, name)).toBeVisible();
}

/** The page of the Projects tab that is active in its pane (one pane shows one). */
export async function shownProjectsPage(page: Page): Promise<FrameLocator> {
  const active = page.locator('[data-testid="shell-tab"][data-kind="projects"][data-active="true"]');
  await expect(active).toHaveCount(1);
  const pane = await page.locator('[data-testid="shell-pane"]', { has: active }).getAttribute("data-pane-id");
  return pageIn(page, String(pane));
}
