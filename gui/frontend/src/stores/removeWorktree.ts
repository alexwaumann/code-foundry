/**
 * worktree.delete confirms in its own dialog (components/worktrees/RemoveWorktreeDialog):
 * "Remove this worktree?", `project @ branch` under it, that its folder goes and its branch
 * stays, and when the worktree has uncommitted entries the files that are lost. Registered as the
 * command's confirm presenter, so every caller (the Projects page's leftover rows and
 * checkout menu, the palette) gets it once the path is known; without one (the palette's
 * context-only invoke) the generic confirm asks.
 *
 * The daemon asks again, a second stage with force, when git refuses the removal for
 * uncommitted work. A yes in this dialog while it showed the loss answers that too (the
 * user saw what goes); otherwise (the files appeared after it opened) the dialog opens
 * again, now with the warning.
 *
 * worktree.delete with ask opens it too (stores/views.ts), on what the call gave: the user's
 * Remove runs worktree.delete, and that run answers the caller (stores/askedDialog).
 */
import { create } from "zustand";
import { uncommittedCount } from "@/lib/leftovers";
import { notify } from "@/lib/notify";
import { errorMessage } from "@/api/stream";
import { answerAsked, askedArgs, onAskedClose, type AskedDialog } from "./askedDialog";
import { invokeConfirmed } from "./commands";
import { registerConfirmPresenter, registerOwnDialog, registerSecondStagePresenter, requestConfirm, type ConfirmRequest } from "./confirm";
import { getUiContext } from "./context";
import { useProjectsStore } from "./projects";

export const REMOVE_WORKTREE_COMMAND = "worktree.delete";

export interface RemoveWorktreeRequest {
  projectId: string;
  path: string;
  /** A call's delete-branch: its branch goes too, when merged (with force, always). */
  deleteBranch?: boolean;
  /** A call's force: removed while something holds it. */
  force?: boolean;
}

interface RemoveWorktreeState {
  pending: (RemoveWorktreeRequest & { resolve: (yes: boolean) => void }) | null;
}

export const useRemoveWorktreeStore = create<RemoveWorktreeState>()(() => ({ pending: null }));

/** Worktree paths whose loss the user accepted in this dialog (consumed by the second stage). */
const accepted = new Set<string>();

/** Opens the dialog; resolves true when the user removes. A second request cancels the first. */
export function requestRemoveWorktree(req: RemoveWorktreeRequest): Promise<boolean> {
  useRemoveWorktreeStore.getState().pending?.resolve(false);
  return new Promise((resolve) => {
    useRemoveWorktreeStore.setState({ pending: { ...req, resolve } });
  });
}

/** Answers the open dialog. A yes while the worktree has uncommitted entries accepts their loss. */
export function answerRemoveWorktree(yes: boolean): void {
  const p = useRemoveWorktreeStore.getState().pending;
  if (!p) return;
  useRemoveWorktreeStore.setState({ pending: null });
  accepted.delete(p.path);
  if (yes && dirtyNow(p)) accepted.add(p.path);
  p.resolve(yes);
}

function worktreeOf(projectId: string, path: string) {
  return useProjectsStore.getState().byId[projectId]?.worktrees.find((w) => w.path === path);
}

function dirtyNow(r: RemoveWorktreeRequest): boolean {
  const w = worktreeOf(r.projectId, r.path);
  return w !== undefined && uncommittedCount(w.status) > 0;
}

/** The worktree a confirm request is about: its worktree arg, in whichever project has it. */
function targetOf(req: ConfirmRequest): RemoveWorktreeRequest | null {
  const path = req.args?.worktree ?? "";
  if (!path) return null;
  const projects = useProjectsStore.getState();
  for (const id of projects.order) if (projects.byId[id]?.worktrees.some((w) => w.path === path && !w.isMain)) return { projectId: id, path };
  return null;
}

function present(req: ConfirmRequest): Promise<boolean> {
  // A new removal: nothing accepted before it carries over.
  accepted.delete(req.args?.worktree ?? "");
  const t = targetOf(req);
  return t ? requestRemoveWorktree({ ...t, deleteBranch: req.args?.["delete-branch"] === "true", force: req.args?.force === "true" }) : requestConfirm(req);
}

function presentSecond(req: ConfirmRequest): Promise<boolean> {
  const t = targetOf(req);
  if (!t) return requestConfirm(req);
  if (accepted.delete(t.path)) return Promise.resolve(true);
  return requestRemoveWorktree(t).finally(() => accepted.delete(t.path));
}

/**
 * worktree.delete with ask: the dialog on the worktree the call named, false for one this window
 * does not have. Remove runs worktree.delete with the call's arguments, which answers the caller;
 * Cancel declines; a caller that goes closes the dialog.
 */
export function openAskedRemoveWorktree(req: RemoveWorktreeRequest, asked: AskedDialog | null): boolean {
  if (!worktreeOf(req.projectId, req.path)) return false;
  let gone = false;
  const unregister = onAskedClose(asked, () => {
    gone = true;
    answerRemoveWorktree(false);
  });
  void requestRemoveWorktree(req).then(async (yes) => {
    unregister();
    if (gone) return;
    if (!yes) {
      answerAsked(asked, "declined");
      return;
    }
    const args = { worktree: req.path, ...(req.deleteBranch && { "delete-branch": "true" }), ...(req.force && { force: "true" }), ...askedArgs(asked) };
    try {
      // The dialog was the question, so the first invoke goes confirmed; uncommitted work asks again
      // unless this dialog showed it (presentSecond). A no there is the user's no.
      if ((await invokeConfirmed(REMOVE_WORKTREE_COMMAND, args, getUiContext(), undefined, { asked: true })) === null) answerAsked(asked, "declined");
    } catch (err) {
      // The dialog has closed: the caller hears the refusal that the user saw.
      notify({ level: "error", title: "Remove Worktree failed", description: errorMessage(err) });
      answerAsked(asked, "refused", errorMessage(err));
    }
  });
  return true;
}

registerConfirmPresenter(REMOVE_WORKTREE_COMMAND, present);
registerOwnDialog(useRemoveWorktreeStore, (s) => s.pending !== null);
registerSecondStagePresenter(REMOVE_WORKTREE_COMMAND, presentSecond);
