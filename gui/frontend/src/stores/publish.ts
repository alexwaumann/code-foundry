import { invokeCommand } from "@/api/command";
import type { Visibility } from "@/lib/publish";
import { invokeConfirmed, refreshCommands } from "./commands";
import { getUiContext } from "./context";

/**
 * Creating a project (project.new, the Add Project dialog's New tab), publishing one to
 * GitHub (project.publish: the New tab's second step, and the publish dialog,
 * components/publish/openPublishDialog.ts) and deleting one the New tab made when its publish was
 * refused (project.delete). Errors reject with the daemon's message,
 * which for a refused publish is gh's own words; nothing is toasted here (the dialogs
 * show errors in place).
 */

export interface CreatedProject {
  id: string;
  name: string;
  path: string;
}

/** project.new: a new project in the projects directory, git initialized. */
export async function createProject(name: string): Promise<CreatedProject> {
  try {
    const res = await invokeConfirmed("project.new", { name });
    if (!res) throw new Error("cancelled");
    const project = JSON.parse(res.resultJson || "{}") as { id?: string; name?: string; path?: string };
    if (!project.id) throw new Error(res.message || "the daemon did not say which project it created");
    return { id: project.id, name: project.name ?? name, path: project.path ?? "" };
  } finally {
    void refreshCommands();
  }
}

export interface PublishRequest {
  projectId: string;
  owner: string;
  /** GitHub repository name; the project's name when empty. */
  name: string;
  visibility: Visibility;
  /** What makes this run the answer to the publish dialog's caller that waits (AskedAnswer.args). */
  args?: Record<string, string>;
}

/**
 * project.publish for one project. The context names only that project, so the
 * daemon judges availability (git, no origin) for it and not for what is selected.
 */
export async function publishProject(req: PublishRequest): Promise<string> {
  const ctx = { ...getUiContext(), activeProjectId: req.projectId, activeWorktreePath: "", activeThreadId: "", activeTerminalId: "", activeWorkspaceId: "" };
  try {
    const res = await invokeConfirmed("project.publish", { project: req.projectId, owner: req.owner, name: req.name, visibility: req.visibility, ...req.args }, ctx);
    if (!res) throw new Error("cancelled");
    return res.message;
  } finally {
    void refreshCommands();
  }
}

/**
 * project.delete for the project the Add Project dialog made, when its publish was refused: the
 * folder goes to the Trash, and only while it holds nothing but what the dialog made (untouched);
 * otherwise the daemon refuses and the project stays as it is.
 */
export async function deleteCreatedProject(projectId: string): Promise<void> {
  const ctx = { ...getUiContext(), activeProjectId: projectId, activeWorktreePath: "", activeThreadId: "", activeTerminalId: "", activeWorkspaceId: "" };
  try {
    await invokeCommand("project.delete", ctx, { project: projectId, untouched: "true" }, undefined, { confirmed: true });
  } finally {
    void refreshCommands();
  }
}
