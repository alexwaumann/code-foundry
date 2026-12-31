/**
 * The cleanup dialog's words (components/worktrees/CleanupWorktreesDialog): `rows` worktrees offered,
 * `picked` of them ticked, their work in `base` ("origin/main" reads "main").
 */
export function cleanupWords(rows: number, picked: number, base: string): { about: string; body: string; confirm: string } {
  const where = base.replace(/^origin\//, "") || "the default branch";
  return {
    about: `${rows === 1 ? "its" : "their"} work is already in ${where}`,
    body: picked === 1 ? "Its folder is deleted. The branch stays." : "The folders are deleted. The branches stay.",
    confirm: picked === 1 ? "Remove 1 worktree" : `Remove ${String(picked)} worktrees`,
  };
}
