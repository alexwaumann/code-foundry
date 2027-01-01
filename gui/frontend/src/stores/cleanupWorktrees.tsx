/**
 * worktree.cleanup confirms in its own dialog (components/worktrees/CleanupWorktreesDialog):
 * one row per worktree that would go (branch, and why in a few words), from the daemon's dry run,
 * each ticked, and the user picks which go: the confirmed call carries them (--worktree). Nothing
 * about the worktrees that stay: one with uncommitted work is never cleaned up (Remove worktree
 * deletes it, asking first). With nothing to remove no dialog opens: a toast says so, with a fetch
 * and a look again. Registered as the command's confirm presenter, so every caller (the project
 * menu, the Worktrees without threads title's Clean up…, the palette) gets it; without a project, or when
 * the dry run fails, the generic confirm asks with the daemon's words.
 *
 * worktree.cleanup with ask opens it too (stores/views.ts), on the worktrees the call picked:
 * the user's Remove runs worktree.cleanup with those still ticked, and that run answers the caller.
 */
import { notify } from "@/lib/notify";
import { create } from "zustand";
import { errorMessage } from "@/api/stream";
import { previewCleanup, removedByCleanup, type CleanupRowView } from "@/api/project";
import { answerAsked, askedArgs, onAskedClose, type AskedDialog } from "./askedDialog";
import { invokeConfirmed, runCommandForResult, type CommandSource } from "./commands";
import { registerConfirmPresenter, registerOwnDialog, requestConfirm, type ConfirmAnswer, type ConfirmRequest } from "./confirm";
import { getUiContext, projectContext } from "./context";
import { findWorktree, useProjectsStore } from "./projects";

export const CLEANUP_COMMAND = "worktree.cleanup";

interface CleanupWorktreesState {
  pending: {
    project: string;
    rows: readonly CleanupRowView[];
    /** The paths of the rows ticked: all of them at first. */
    picked: readonly string[];
    resolve: (picked: readonly string[] | null) => void;
  } | null;
}

export const useCleanupWorktreesStore = create<CleanupWorktreesState>()(() => ({ pending: null }));

/** Opens the dialog on these rows of the project; resolves with the paths the user removes, null when they do not. A second request cancels the first. */
export function requestCleanupWorktrees(project: string, rows: readonly CleanupRowView[]): Promise<readonly string[] | null> {
  useCleanupWorktreesStore.getState().pending?.resolve(null);
  return new Promise((resolve) => {
    useCleanupWorktreesStore.setState({ pending: { project, rows, picked: rows.map((r) => r.path), resolve } });
  });
}

/** Ticks or unticks the row at path. */
export function toggleCleanupPick(path: string): void {
  const p = useCleanupWorktreesStore.getState().pending;
  if (!p) return;
  const picked = p.picked.includes(path) ? p.picked.filter((x) => x !== path) : p.rows.map((r) => r.path).filter((x) => x === path || p.picked.includes(x));
  useCleanupWorktreesStore.setState({ pending: { ...p, picked } });
}

/** Answers the open dialog: a yes removes the rows ticked (none ticked is no yes). */
export function answerCleanupWorktrees(yes: boolean): void {
  const p = useCleanupWorktreesStore.getState().pending;
  if (!p) return;
  useCleanupWorktreesStore.setState({ pending: null });
  p.resolve(yes && p.picked.length > 0 ? p.picked : null);
}

/** "No merged worktrees", with a fetch and a look again: no dialog for nothing to remove. */
function toastNothingToRemove(project: string): void {
  notify({
    level: "info",
    title: "No merged worktrees",
    action: {
      label: "Fetch and look again",
      onClick: () => {
        void lookAgain(project);
      },
    },
  });
}

/** Fetches, then cleans up as the menu does: the dialog when something would go now, the toast again otherwise. */
async function lookAgain(project: string): Promise<void> {
  const ctx = projectContext(project);
  if ((await runCommandForResult("git.fetch", { project }, { ctx, quiet: true })) === null) return;
  const res = await runCommandForResult(CLEANUP_COMMAND, { project }, { ctx, quiet: true });
  if (res) toastCleanupResult(res.resultJson);
}

async function present(req: ConfirmRequest): Promise<ConfirmAnswer> {
  const project = req.args?.project || getUiContext().activeProjectId;
  if (!project) return requestConfirm(req);
  let rows: CleanupRowView[];
  try {
    rows = await previewCleanup(project);
  } catch {
    return requestConfirm(req);
  }
  // A call that named its worktrees is asked about those alone: the picks only ever narrow it.
  const named = (req.args?.worktree ?? "").split("\n").filter(Boolean);
  if (named.length > 0) rows = rows.filter((r) => named.includes(r.path));
  if (rows.length === 0) {
    toastNothingToRemove(project);
    return false;
  }
  const picked = await requestCleanupWorktrees(project, rows);
  return picked ? { args: { worktree: picked.join("\n") } } : false;
}

/**
 * worktree.cleanup with ask: the dialog on the worktrees the call picked (the daemon's dry run
 * found them), false when this window has none of them. Their rows come from the window's
 * worktrees and take their kind from worktree.cleanable once it answers. Remove runs
 * worktree.cleanup on those, which answers the caller; Cancel declines; a caller that goes
 * closes the dialog.
 */
export function openAskedCleanup(project: string, picks: readonly string[], asked: AskedDialog | null): boolean {
  const data = useProjectsStore.getState();
  const rows = picks.flatMap((path): CleanupRowView[] => {
    const w = findWorktree(data, project, path);
    return w ? [{ path, branch: w.branch || path.slice(path.lastIndexOf("/") + 1), kind: "", baseRef: w.status.baseRef ?? "" }] : [];
  });
  if (rows.length === 0) return false;
  let gone = false;
  const unregister = onAskedClose(asked, () => {
    gone = true;
    answerCleanupWorktrees(false);
  });
  const done = requestCleanupWorktrees(project, rows);
  const shown = useCleanupWorktreesStore.getState().pending;
  void previewCleanup(project).then(
    (preview) => {
      // Still the dialog these rows opened: each takes its kind, as the window's own Clean up shows it.
      const p = useCleanupWorktreesStore.getState().pending;
      if (p !== shown || !p) return;
      const byPath = new Map(preview.map((r) => [r.path, r]));
      useCleanupWorktreesStore.setState({ pending: { ...p, rows: rows.map((r) => byPath.get(r.path) ?? r) } });
    },
    () => {},
  );
  void done.then(async (picked) => {
    unregister();
    if (gone) return;
    if (!picked) {
      answerAsked(asked, "declined");
      return;
    }
    try {
      const res = await invokeConfirmed(CLEANUP_COMMAND, { project, worktree: picked.join("\n"), ...askedArgs(asked) }, projectContext(project), undefined, { asked: true });
      if (res === null) answerAsked(asked, "declined");
      else toastCleanupResult(res.resultJson);
    } catch (err) {
      // The dialog has closed: the caller hears the refusal that the user saw.
      notify({ level: "error", title: "Clean Up Worktrees failed", description: errorMessage(err) });
      answerAsked(asked, "refused", errorMessage(err));
    }
  });
  return true;
}

registerConfirmPresenter(CLEANUP_COMMAND, present);
registerOwnDialog(useCleanupWorktreesStore, (s) => s.pending !== null);

/**
 * "Removed 4 worktrees" with the branches under it, or "No merged worktrees to remove".
 * `inView` (run from the list whose rows go): only the second, as the list shows the first.
 */
export function toastCleanupResult(resultJson: string, source: CommandSource = {}): void {
  const gone = removedByCleanup(resultJson);
  if (gone.length === 0) {
    notify({ level: "success", title: "No merged worktrees to remove" });
    return;
  }
  if (source.inView) return;
  notify({
    level: "success",
    title: `Removed ${String(gone.length)} ${gone.length === 1 ? "worktree" : "worktrees"}`,
    description: (
      <span className="block text-code text-cf-text-secondary" data-testid="cleanup-toast-branches">
        {gone.map((b) => (
          <span key={b} className="block truncate">
            {b}
          </span>
        ))}
      </span>
    ),
  });
}
