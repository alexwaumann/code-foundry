/**
 * Actions behind the Projects page and the workspace member list. Each is a registry
 * command invoked with an explicit context or args (the palette, CLI and keybindings
 * reach the same code), or a selection change.
 */
import { startCommandNamed } from "@/keys/bindings";
import { openAddProject } from "@/components/addproject/openAddProject";
import { runCommand, type CommandSource } from "./commands";
import { worktreeContext } from "./context";
import { openPublishDialog } from "@/components/publish/openPublishDialog";

/**
 * worktree.delete, confirmed in the remove-worktree dialog (components/worktrees/openRemoveWorktree.ts:
 * the path that goes, the branch that stays, the uncommitted files that are lost). The path
 * is passed as an arg so the dialog knows the worktree.
 */
export function removeWorktree(projectId: string, path: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand("worktree.delete", { worktree: path }, worktreeContext(projectId, path), source);
}

/** project.publish's presenter for the project: the publish dialog (owner, name, visibility). */
export function publishProject(projectId: string): void {
  openPublishDialog(projectId);
}

/**
 * project.add: the Add Project dialog. Opened directly when the daemon does not list
 * project.add (one older than the dialog): its On this Mac tab still works there.
 */
export function addProject(): void {
  if (!startCommandNamed("project.add")) openAddProject();
}

