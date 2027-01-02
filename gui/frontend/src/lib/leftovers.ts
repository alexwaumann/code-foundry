/**
 * What removing a worktree loses, in the remove dialog's words (components/worktrees/RemoveWorktreeDialog)
 * and for a thread's checkouts (stores/threadProjects). Pure; git facts come from the daemon (status
 * counts), never re-derived.
 */
import type { GitStatusView } from "@/api/project";

/** Staged, modified, untracked and conflicted entries: what removing the worktree loses. */
export function uncommittedCount(st: Pick<GitStatusView, "staged" | "modified" | "untracked" | "conflicted">): number {
  return st.staged + st.modified + st.untracked + (st.conflicted ?? 0);
}

const plural = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? "" : "s"}`;

/** The remove dialog's warning: "4 uncommitted files are lost for good." */
export function lossLine(n: number): string {
  return `${plural(n, "uncommitted file")} ${n === 1 ? "is" : "are"} lost for good.`;
}

/** The remove dialog's file list: the first eight paths, then how many more ("and 3 more"; 0 when none). */
export function lossFiles(paths: readonly string[], total: number, shown = 8): { names: readonly string[]; more: number } {
  const first = paths.slice(0, shown);
  return { names: first, more: Math.max(0, total - first.length) };
}
