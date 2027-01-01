/**
 * Actions behind the Projects page and the workspace member list. Each is a registry
 * command invoked with an explicit context or args (the palette, CLI and keybindings
 * reach the same code), or a selection change.
 */
import { FINDER_BUNDLE_ID } from "@/api/gitops";
import { startCommandNamed } from "@/keys/bindings";
import { openAddProject } from "@/components/addproject/openAddProject";
import { newTerminalInContext } from "@/shell/terminalActions";
import { toastCleanupResult } from "@/components/worktrees/openCleanupWorktrees";
import { runCommand, runCommandForResult, type CommandSource } from "./commands";
import { composeIn } from "./compose";
import { projectContext, worktreeContext } from "./context";
import { openPublishDialog } from "@/components/publish/openPublishDialog";
import { mainWorktreePath, useProjectsStore } from "./projects";
import { archiveThread } from "./threadActions";
import { useUiStore } from "./ui";

/** terminal.new in the worktree; its tab opens (focused) in the focused pane. */
export function newTerminalIn(projectId: string, path: string): Promise<boolean> {
  return newTerminalInContext(worktreeContext(projectId, path));
}

/**
 * worktree.delete, confirmed in the remove-worktree dialog (components/worktrees/openRemoveWorktree.ts:
 * the path that goes, the branch that stays, the uncommitted files that are lost). The path
 * is passed as an arg so the dialog knows the worktree.
 */
export function removeWorktree(projectId: string, path: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand("worktree.delete", { worktree: path }, worktreeContext(projectId, path), source);
}

/**
 * A leftover worktree's Resume: the newest archived thread that worked there, unarchived
 * (thread.archive) and shown with its prompt focused; with none, the composer in that
 * checkout.
 */
export async function resumeWorktree(projectId: string, path: string, archivedThreadId: string | null): Promise<void> {
  if (archivedThreadId === null) {
    composeIn(projectId, path);
    return;
  }
  // The thread opens: that is the result, so no success toast.
  if (await archiveThread(archivedThreadId, false, { inView: true })) useUiStore.getState().select({ kind: "thread", id: archivedThreadId }, { focusPrompt: true });
}

/**
 * worktree.cleanup for every merged, clean, unheld worktree of the project
 * (confirmed in the cleanup dialog, which lists them). A worktree with uncommitted work is
 * never part of it. The result toast names only what went; from the leftover list's button
 * (`inView`) the rows going are the result, so only "nothing to remove" is toasted.
 */
export async function cleanupMergedWorktrees(projectId: string, source: CommandSource = {}): Promise<boolean> {
  const res = await runCommandForResult("worktree.cleanup", { project: projectId }, { ctx: projectContext(projectId), quiet: true });
  if (!res) return false;
  toastCleanupResult(res.resultJson, source);
  return true;
}

/** file.open-in Finder on the project's main checkout (a folder without git: the folder). */
export function revealProject(projectId: string): Promise<boolean> {
  const main = mainWorktreePath(useProjectsStore.getState(), projectId);
  return runCommand("file.open-in", { base: main, app: FINDER_BUNDLE_ID }, worktreeContext(projectId, main));
}

/** project.remove (confirmed). */
export function unregisterProject(projectId: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand("project.remove", {}, projectContext(projectId), source);
}

/** project.publish's presenter for the project: the publish dialog (owner, name, visibility). */
export function publishProject(projectId: string): void {
  openPublishDialog(projectId);
}

/** git.init: a folder without git becomes a repository with an empty first commit. */
export function initGitIn(projectId: string, source: CommandSource = {}): Promise<boolean> {
  return runCommand("git.init", { project: projectId }, projectContext(projectId), source);
}

/**
 * A project header's Refresh: git.fetch --project, which fetches in its main worktree when it
 * has a remote (the gitops toasts report that, a failure included) and reads the project
 * again, quietly (its result is the header's freshness). A failure to read it is toasted.
 */
export async function refreshProject(projectId: string): Promise<void> {
  await runCommandForResult("git.fetch", { project: projectId }, { ctx: projectContext(projectId), quiet: true });
}

/**
 * project.add: the Add Project dialog. Opened directly when the daemon does not list
 * project.add (one older than the dialog): its On this Mac tab still works there.
 */
export function addProject(): void {
  if (!startCommandNamed("project.add")) openAddProject();
}

