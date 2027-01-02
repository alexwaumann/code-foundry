/**
 * Shows a project's or a workspace's page in the Projects tab, for what has just added one (the
 * Add Project dialog).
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
