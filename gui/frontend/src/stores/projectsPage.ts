/**
 * The Projects view's own state outside the UI store: each page's scroll position (in memory
 * only, by panel key, so coming back to a page finds it where it was). The row a page moves its
 * cursor to is the tab's (its `worktree` param, from project.open --worktree).
 */
import { useProjectsStore } from "./projects";
import { projectPage, useUiStore, workspacePage } from "./ui";

/** Shows a workspace's page (a workspace just added, or picked); the keyboard is on the page's list, no row picked. */
export function showWorkspacePage(workspaceId: string): void {
  useUiStore.getState().select(workspacePage(workspaceId));
}

/** Shows a project from anywhere (a project just added): its page. False for an unknown project. */
export function showProjectOnProjectsPage(projectId: string): boolean {
  const projects = useProjectsStore.getState();
  if (!projects.byId[projectId]) return false;
  useUiStore.getState().select(projectPage(projectId));
  return true;
}

/** Each page's scroll offset by its panel key; not persisted (a reload starts at the top). */
const scrollTops = new Map<string, number>();

export function savedScrollTop(key: string): number {
  return scrollTops.get(key) ?? 0;
}

export function saveScrollTop(key: string, top: number): void {
  if (top > 0) scrollTops.set(key, top);
  else scrollTops.delete(key);
}
