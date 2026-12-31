/**
 * A thread's project set from the thread info card: thread.project.add and
 * thread.project.remove, the registry's commands. Removing asks nothing: the checkout stays on
 * disk with its work, and the toast's Undo adds the project back, onto the same checkout. Either
 * leaves the workspace the thread came from, and is noted in the timeline.
 */
import { create } from "zustand";
import { uncommittedCount } from "@/lib/leftovers";
import { notify } from "@/lib/notify";
import { runCommandForResult } from "./commands";
import { findWorktree, useProjectsStore } from "./projects";
import { getThreadsById } from "./threads";
import { getWorkspacesById } from "./workspaces";
import { threadContext } from "./threadActions";

/** The project each thread is adding right now (the daemon may be making its worktree), by thread id. */
export const useAddingProjectStore = create<{ byThread: Readonly<Record<string, string>> }>()(() => ({ byThread: {} }));

/** The project thread `threadId` is adding, "" while none. */
export function useAddingProject(threadId: string): string {
  return useAddingProjectStore((s) => s.byThread[threadId] ?? "");
}

function setAdding(threadId: string, projectId: string): void {
  useAddingProjectStore.setState((s) => ({
    byThread: projectId ? { ...s.byThread, [threadId]: projectId } : Object.fromEntries(Object.entries(s.byThread).filter(([id]) => id !== threadId)),
  }));
}

/**
 * Adds one project. The project row says "Adding <name>…" until the daemon answers (in
 * worktree mode it makes the worktree first, which takes a moment); the row's "+N" is the
 * result, a failure toasts.
 */
export async function addThreadProject(threadId: string, projectId: string): Promise<boolean> {
  setAdding(threadId, projectId);
  try {
    return (await runCommandForResult("thread.project.add", { project: projectId }, { ctx: threadContext(threadId), quiet: true })) !== null;
  } finally {
    setAdding(threadId, "");
  }
}

/**
 * Removes a member that is not the cwd's, whose checkout is at `path`; the checkout stays on disk.
 * The card's project row shows one fewer, and a toast says so, with the changes that stay on disk
 * when it has some, and Undo, which puts back what was there (undoThreadProjectRemove).
 */
export async function removeThreadProject(threadId: string, projectId: string, path = ""): Promise<boolean> {
  const was = getThreadsById()[threadId];
  const before = { projectIds: [...(was?.projectIds ?? [])], workspaceId: was?.workspaceId ?? "" };
  const projects = useProjectsStore.getState();
  const name = projects.byId[projectId]?.name ?? projectId;
  const w = path ? findWorktree(projects, projectId, path) : undefined;
  const changes = w !== undefined && uncommittedCount(w.status) > 0;
  if ((await runCommandForResult("thread.project.remove", { project: projectId }, { ctx: threadContext(threadId), inView: true })) === null) return false;
  notify({
    level: "success",
    title: changes ? `${name} is out of this thread, its changes stay on disk` : `${name} is out of this thread`,
    action: {
      label: "Undo",
      onClick: () => {
        void undoThreadProjectRemove(threadId, projectId, before);
      },
    },
  });
  return true;
}

/**
 * Undo of removeThreadProject: the project goes back onto its checkout, and a thread that
 * followed a workspace follows it again, as long as its projects are then the workspace's (the
 * removal left the workspace; thread.edit --workspace changes only that reference).
 */
export async function undoThreadProjectRemove(threadId: string, projectId: string, before: { projectIds: readonly string[]; workspaceId: string }): Promise<boolean> {
  if (!(await addThreadProject(threadId, projectId))) return false;
  const ws = before.workspaceId ? getWorkspacesById()[before.workspaceId] : undefined;
  if (!ws || !sameSet(before.projectIds, ws.members.map((m) => m.projectId))) return true;
  return (await runCommandForResult("thread.edit", { workspace: ws.id }, { ctx: threadContext(threadId), quiet: true })) !== null;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const s = new Set(a);
  return s.size === new Set(b).size && b.every((x) => s.has(x));
}
