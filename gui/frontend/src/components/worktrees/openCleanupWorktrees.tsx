/**
 * worktree.cleanup's question, Clean up worktrees (./CleanupWorktreesDialog.tsx), as a call opens it:
 * one row per worktree that would go (branch, and why in a few words), from the daemon's dry run,
 * each ticked, and the user picks which go: the confirmed call carries them (--worktree). Nothing
 * about the worktrees that stay: one with uncommitted work is never cleaned up (Remove worktree
 * deletes it, asking first). With nothing to remove no dialog opens: a toast says so, with a fetch
 * and a look again. Registered as the command's confirm presenter, so every caller (the project
 * menu, the Worktrees without threads title's Clean up…, the palette) gets it; without a project, or when
 * the dry run fails, the generic confirm asks with the daemon's words.
 *
 * worktree.cleanup with ask opens it too (stores/views.ts), on the worktrees the call picked:
 * the user's Remove runs worktree.cleanup with those still ticked, and that run answers the caller,
 * who says what went. With none left to go by then, it does not open, and the caller hears that
 * none went (AskedAnswer.nothing).
 */
import { notify } from "@/lib/notify";
import { defineDialog, openDialog, openedDialogs, type OpenedEntry } from "@/lib/openDialog";
import { errorMessage } from "@/api/stream";
import { previewCleanup, removedByCleanup, type CleanupRowView } from "@/api/project";
import { openAsked } from "@/stores/askedDialog";
import { AskedAnswer, answerRefusal, showAsked } from "@/stores/askedOpenDialog";
import { invokeConfirmed, runCommandForResult, type CommandSource } from "@/stores/commands";
import { registerConfirmPresenter, requestConfirm, type ConfirmAnswer, type ConfirmRequest } from "@/stores/confirm";
import { getUiContext, projectContext } from "@/stores/context";
import { findWorktree, useProjectsStore } from "@/stores/projects";
import { CleanupWorktreesDialog, type CleanupWorktreesProps } from "./CleanupWorktreesDialog";

export const CLEANUP_COMMAND = "worktree.cleanup";

/** The window's Clean up worktrees, for one project at a time. */
export const CleanUpWorktrees = defineDialog(CleanupWorktreesDialog);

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
  // Open already, it stays as the user left it, with the keyboard, and this one is a no.
  const r = await openDialog(CleanUpWorktrees, { project, rows }).catch(() => null);
  return r?.status === "resolved" ? { args: { worktree: r.data.join("\n") } } : false;
}

const isCleanUpWorktrees = (e: OpenedEntry) => e.open && e.definition === (CleanUpWorktrees as unknown);

/**
 * Shows the dialog for a caller's ask, then runs worktree.cleanup on the worktrees still ticked,
 * which answers the caller. Closing it declines; a caller that goes closes it.
 */
async function showForCaller(props: CleanupWorktreesProps, answer: AskedAnswer | null): Promise<void> {
  const r = await showAsked(CleanUpWorktrees, props, answer);
  if (r?.status !== "resolved") return;
  const { project } = props;
  try {
    const res = await invokeConfirmed(CLEANUP_COMMAND, { project, worktree: r.data.join("\n"), ...answer?.args }, projectContext(project), undefined, { asked: true });
    // A caller that waits hears what went and says it where it shows (a page whose rows go says
    // nothing); for one that does not, the window says it.
    if (res === null) answerRefusal(answer, null, null);
    else if (answer === null) toastCleanupResult(res.resultJson);
  } catch (err) {
    // The dialog has closed: the caller hears the refusal that the user saw.
    answerRefusal(answer, errorMessage(err), "Clean Up Worktrees failed");
  }
}

/**
 * worktree.cleanup with ask (its ShowView): the dialog on the worktrees the call picked (the daemon's
 * dry run found them), which the window must have. Their rows come from the window's worktrees, and
 * take their kind from worktree.cleanable once it answers. A call that picked none is asked about
 * every worktree that would go, as the window's own Clean up asks: the rows of that dry run.
 */
export function presentAskedCleanup(params: Readonly<Record<string, string>> | undefined): void {
  const project = params?.project ?? "";
  const picks = (params?.worktree ?? "").split("\n").filter(Boolean);
  openAsked(params, () => openedDialogs.getState().some(isCleanUpWorktrees), (asked) => {
    if (picks.length === 0) {
      const answer = asked ? new AskedAnswer(asked) : null;
      previewCleanup(project).then(
        (rows) => {
          if (rows.length > 0) void showForCaller({ project, rows }, answer);
          // Another run removed them meanwhile: nothing to ask, which is no failure.
          else answer?.nothing();
        },
        (err: unknown) => {
          answer?.unavailable(errorMessage(err));
        },
      );
      return null;
    }
    const data = useProjectsStore.getState();
    const rows = picks.flatMap((path): CleanupRowView[] => {
      const w = findWorktree(data, project, path);
      return w ? [{ path, branch: w.branch || path.slice(path.lastIndexOf("/") + 1), kind: "", baseRef: w.status.baseRef ?? "" }] : [];
    });
    if (rows.length === 0) return "the window does not have those worktrees yet";
    void showForCaller({ project, rows }, asked ? new AskedAnswer(asked) : null);
    return null;
  });
}

registerConfirmPresenter(CLEANUP_COMMAND, present);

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
