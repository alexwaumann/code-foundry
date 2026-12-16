/**
 * The project store's tree window (store/project/files.go, fsevents.go): what changed on a
 * worktree's disk is gathered for 1 s from the first change, then published at once, in the
 * daemon's order: the paths that changed (WorktreeFilesChanged, only for a worktree with a
 * live thread), the worktree's status (worktree_updated, when it changed) and its detail
 * (worktree_detail_updated, only while someone read the detail in the last 10 minutes). The
 * last two do not wait when the app itself wrote the file.
 */

/** What one worktree gathered in its open window. */
export interface TreeWindow {
  /** Each path written, worktree-relative, and whether a file was there before the window. */
  files: Map<string, boolean>;
  /** Its status changed (git status counts, HEAD). */
  status: boolean;
  /** Its detail changed. */
  detail: boolean;
}

/** fsevents.go treeDeb: the window from a worktree's first change to its refresh. */
export const TREE_WINDOW_MS = 1000;

export class TreeWindows {
  private open = new Map<string, { w: TreeWindow; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly flush: (worktree: string, w: TreeWindow) => void) {}

  /** The worktree's open window, opened now when it has none. */
  at(worktree: string): TreeWindow {
    const o = this.open.get(worktree);
    if (o) return o.w;
    const w: TreeWindow = { files: new Map(), status: false, detail: false };
    const timer = setTimeout(() => {
      this.open.delete(worktree);
      this.flush(worktree, w);
    }, TREE_WINDOW_MS);
    this.open.set(worktree, { w, timer });
    return w;
  }

  /** A path changed: the first change in the window says whether it was there before. */
  touch(worktree: string, rel: string, existed: boolean): void {
    const w = this.at(worktree);
    if (!w.files.has(rel)) w.files.set(rel, existed);
  }

  /** Every open window dropped (a reset, or a worktree removed with `only`). */
  drop(only?: string): void {
    for (const [k, o] of this.open) {
      if (only !== undefined && k !== only) continue;
      clearTimeout(o.timer);
      this.open.delete(k);
    }
  }
}
