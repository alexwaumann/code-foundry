/**
 * A thread's project set from the thread info card: thread.project.add and
 * thread.project.remove, the registry's commands. Removing asks nothing: the checkout stays on
 * disk with its work, and the daemon's undo adds the project back, onto the same checkout. Either
 * leaves the workspace the thread came from, and is noted in the timeline.
 */
import { create } from "zustand";
import { runCommandForResult } from "./commands";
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
 * Removes a member that is not the cwd's; the checkout stays on disk. The card's project row shows
 * one fewer, and the Undo toast (stores/undos.ts) puts back what was there: the project on the
 * same checkout, the workspace the thread followed, the pull requests it linked there.
 */
export async function removeThreadProject(threadId: string, projectId: string): Promise<boolean> {
  return (await runCommandForResult("thread.project.remove", { project: projectId }, { ctx: threadContext(threadId), inView: true })) !== null;
}
