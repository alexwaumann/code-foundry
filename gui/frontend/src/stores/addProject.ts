import { inspectFolder, registerProject, type AddedProjectView, type FolderInfoView } from "@/api/addProject";
import { invokeConfirmed, refreshCommands } from "./commands";
import type { Visibility } from "@/lib/publish";
import { useProjectsStore } from "./projects";
import { showProjectOnProjectsPage } from "./projectsPage";

/**
 * What the Add Project dialog (components/addproject/AddProjectDialog.tsx) runs, and what outlives
 * one opening of it: adding a folder, a folder of repositories as a workspace, and showing what was
 * added once it arrives.
 */

/** The Add Project dialog's tabs, in display order. */
export type AddProjectTab = "new" | "local" | "github";

/** What the user added in the dialog, which a caller's project.add with ask waits for. */
export type AddedInDialog = { project: string } | { workspace: string };

/** The New tab's call in flight: project.new, project.publish, project.delete, or none. */
export type NewProjectBusy = "create" | "publish" | "delete" | null;

/** A refused publish: gh's words, and what was tried, which the step starts with. */
export interface RefusedPublish {
  error: string;
  owner: string;
  visibility: Visibility | null;
  /** The name on GitHub that was tried. */
  name: string;
}

/** A folder that is no git repository but holds some: the path as typed, and how many. */
export interface FolderChoiceAsk {
  typed: string;
  repos: number;
}

/**
 * Adds a folder as a project (the On this Mac tab, and an existing clone destination)
 * with project.add: resolves with the project's id and name. Errors reject with
 * the daemon's message; nothing is toasted (the dialog shows them in place). Commands
 * are refreshed afterwards so their When guards see the new project.
 */
export async function registerFolder(path: string): Promise<AddedProjectView> {
  try {
    return await registerProject(trimSlash(path));
  } finally {
    void refreshCommands();
  }
}

function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * The folder-of-repos scan: the folder when it is not a git repository but has git
 * repositories directly inside it, so the dialog offers to add it as a workspace; null
 * otherwise. Null too when the daemon cannot say (a path it refuses): the dialog then adds
 * the folder as before, and project.add reports the error.
 */
export async function folderOfRepos(path: string): Promise<FolderInfoView | null> {
  try {
    const f = await inspectFolder(trimSlash(path));
    return !f.isRepo && f.childRepos.length > 0 ? f : null;
  } catch {
    return null;
  }
}

/** A workspace that workspace.new --root made. */
export interface AddedWorkspaceView {
  id: string;
  name: string;
}

/**
 * Adds a folder of repositories as a workspace (workspace.new --root): each repository
 * inside becomes a project, and a rooted workspace named after the folder holds them.
 * Errors reject with the daemon's message; nothing is toasted (the dialog shows them).
 */
export async function addFolderAsWorkspace(path: string): Promise<AddedWorkspaceView> {
  try {
    const res = await invokeConfirmed("workspace.new", { root: trimSlash(path) });
    if (!res) throw new Error("cancelled");
    const w = JSON.parse(res.resultJson || "{}") as { id?: string; name?: string };
    if (!w.id) throw new Error(res.message || "the daemon did not say which workspace it made");
    return { id: w.id, name: w.name ?? w.id };
  } finally {
    void refreshCommands();
  }
}

/**
 * Shows a project just added (its row on the Projects page) once the projects store has it: the command or
 * clone answers before the project event arrives on the event stream. Gives up after
 * timeoutMs (the user can open it from the Projects page).
 */
export function selectAddedProject(projectId: string, timeoutMs = 5000): void {
  if (useProjectsStore.getState().byId[projectId]) {
    showProjectOnProjectsPage(projectId);
    return;
  }
  const timer = setTimeout(() => {
    unsub();
  }, timeoutMs);
  const unsub = useProjectsStore.subscribe((s) => {
    if (!s.byId[projectId]) return;
    clearTimeout(timer);
    unsub();
    showProjectOnProjectsPage(projectId);
  });
}
