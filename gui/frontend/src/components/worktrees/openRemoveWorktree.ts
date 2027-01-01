/**
 * worktree.delete's question, Remove Worktree (./RemoveWorktreeDialog.tsx), as a call opens it:
 * registered as the command's confirm presenter, so every caller (the Projects page's leftover rows
 * and checkout menu, the palette) gets it once the path is known; without one (the palette's
 * context-only invoke) the generic confirm asks.
 *
 * The daemon asks again, a second stage with force, when git refuses the removal for uncommitted
 * work. A yes in this dialog while it showed the loss answers that too (the user saw what goes);
 * otherwise (the files appeared after it opened) the dialog opens again, now with the warning.
 *
 * worktree.delete with ask opens it too (stores/views.ts), on what the call gave: the user's Remove
 * runs worktree.delete, and that run answers the caller.
 */
import { notify } from "@/lib/notify";
import { defineDialog, openDialog, openedDialogs, type OpenedEntry } from "@/lib/openDialog";
import type { DialogResult } from "@/lib/dialogResult";
import { errorMessage } from "@/api/stream";
import { openAsked } from "@/stores/askedDialog";
import { AskedAnswer, showAsked } from "@/stores/askedOpenDialog";
import { invokeConfirmed } from "@/stores/commands";
import { registerConfirmPresenter, registerSecondStagePresenter, requestConfirm, type ConfirmRequest } from "@/stores/confirm";
import { getUiContext } from "@/stores/context";
import { findWorktree, useProjectsStore } from "@/stores/projects";
import { RemoveWorktreeDialog, type RemoveWorktreeAnswer, type RemoveWorktreeProps } from "./RemoveWorktreeDialog";

export const REMOVE_WORKTREE_COMMAND = "worktree.delete";

/** The window's Remove Worktree, for one worktree at a time. */
export const RemoveWorktree = defineDialog(RemoveWorktreeDialog);

/** Worktree paths whose loss the user accepted in this dialog (consumed by the second stage). */
const accepted = new Set<string>();

/** The user's answer to the dialog: a yes while it showed uncommitted files accepts their loss. */
function answered(path: string, result: DialogResult<RemoveWorktreeAnswer> | null): boolean {
  accepted.delete(path);
  if (result?.status !== "resolved") return false;
  if (result.data.lossShown) accepted.add(path);
  return true;
}

/** Opens the dialog; true when the user removes. Open already, it stays, with the keyboard, and this one is a no. */
async function ask(props: RemoveWorktreeProps): Promise<boolean> {
  return answered(props.path, await openDialog(RemoveWorktree, props).catch(() => null));
}

/** The worktree a confirm request is about: its worktree arg, in whichever project has it. */
function targetOf(req: ConfirmRequest): RemoveWorktreeProps | null {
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
  return t ? ask({ ...t, deleteBranch: req.args?.["delete-branch"] === "true", force: req.args?.force === "true" }) : requestConfirm(req);
}

function presentSecond(req: ConfirmRequest): Promise<boolean> {
  const t = targetOf(req);
  if (!t) return requestConfirm(req);
  if (accepted.delete(t.path)) return Promise.resolve(true);
  return ask(t).finally(() => accepted.delete(t.path));
}

const isRemoveWorktree = (e: OpenedEntry) => e.open && e.definition === (RemoveWorktree as unknown);

/**
 * Shows the dialog for a caller's ask, then runs worktree.delete with the call's arguments, which
 * answers the caller. Closing it declines; a caller that goes closes it.
 */
async function showForCaller(props: RemoveWorktreeProps, answer: AskedAnswer | null): Promise<void> {
  if (!answered(props.path, await showAsked(RemoveWorktree, props, answer))) return;
  const args = { worktree: props.path, ...(props.deleteBranch && { "delete-branch": "true" }), ...(props.force && { force: "true" }), ...answer?.args };
  try {
    // The dialog was the question, so the first invoke goes confirmed; uncommitted work asks again
    // unless this dialog showed it (presentSecond). A no there is the user's no.
    if ((await invokeConfirmed(REMOVE_WORKTREE_COMMAND, args, getUiContext(), undefined, { asked: true })) === null) answer?.answer("declined");
  } catch (err) {
    // The dialog has closed: the caller hears the refusal that the user saw.
    notify({ level: "error", title: "Remove Worktree failed", description: errorMessage(err) });
    answer?.answer("refused", errorMessage(err));
  }
}

/** worktree.delete with ask (its ShowView): the dialog on the worktree the call named, which the window must have. */
export function presentAskedRemoveWorktree(params: Readonly<Record<string, string>> | undefined): void {
  const props: RemoveWorktreeProps = {
    projectId: params?.project ?? "",
    path: params?.worktree ?? "",
    deleteBranch: params?.["delete-branch"] === "true",
    force: params?.force === "true",
  };
  openAsked(params, () => openedDialogs.getState().some(isRemoveWorktree), (asked) => {
    if (!findWorktree(useProjectsStore.getState(), props.projectId, props.path)) return "the window does not have that worktree yet";
    void showForCaller(props, asked ? new AskedAnswer(asked) : null);
    return null;
  });
}

registerConfirmPresenter(REMOVE_WORKTREE_COMMAND, present);
registerSecondStagePresenter(REMOVE_WORKTREE_COMMAND, presentSecond);
