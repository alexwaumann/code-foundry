/**
 * The action editor (./ActionDialog.tsx) and a failed setup run's output (./ActionRunDialog.tsx) as
 * a call opens them: a thread's header menu, a Projects row or its project's menu, a pencil, the
 * palette's New Action and a caller's action.add or action.edit with ask; the failed setup toast's
 * Open. They save and delete through the action.add / action.edit / action.remove registry commands
 * (stores/actionActions.ts), and add no user action of their own.
 */
import { ACTION_ICONS } from "@/api/actions";
import { defineDialog, openDialog } from "@/lib/openDialog";
import { openAskedDialog, showAsked } from "@/stores/askedOpenDialog";
import { ActionEditorDialog, type ActionEditorTarget, type GivenAction } from "./ActionDialog";
import { ActionRunOutputDialog } from "./ActionRunDialog";

/** The window's action editor, for one action at a time. */
export const ActionEditor = defineDialog(ActionEditorDialog);

/** A finished background run's captured output. */
export const ActionRunOutput = defineDialog(ActionRunOutputDialog);

/**
 * Opens the editor. Deferred, so the menu that picked "New action…" or a pencil finishes
 * closing (and handing focus back) before the dialog takes it.
 */
export function openActionEditor(target: ActionEditorTarget): void {
  queueMicrotask(() => {
    void showAsked(ActionEditor, { target, asked: null }, null);
  });
}

/** What a call of action.add or action.edit with ask gave for the action. */
function givenAction(params: Readonly<Record<string, string>> | undefined): GivenAction {
  const given: GivenAction = {};
  if (params?.name !== undefined) given.name = params.name;
  if (params?.command !== undefined) given.command = params.command;
  const icon = ACTION_ICONS.find((n) => n === params?.icon);
  if (icon) given.icon = icon;
  if (params?.["on-worktree-create"] !== undefined) given.onWorktreeCreate = params["on-worktree-create"] === "true";
  if (params?.mode) given.mode = params.mode;
  return given;
}

/**
 * action.add or action.edit with ask (their ShowView): the editor, with what the call gave. A
 * caller that waits names this window (stores/askedOpenDialog.ts).
 */
export function presentAskedActionEditor(name: "action.add" | "action.edit", params: Readonly<Record<string, string>> | undefined): void {
  const projectId = params?.project ?? "";
  const actionId = params?.action ?? "";
  const given = givenAction(params);
  openAskedDialog(params, ActionEditor, (asked) => {
    // The daemon names both; a ShowView without them is no ask that the editor can take.
    if (!projectId || (name === "action.edit" && !actionId)) return "the call named no project or action for the editor";
    const target: ActionEditorTarget = name === "action.add" ? { mode: "new", projectId, from: "projects", given } : { mode: "edit", actionId, projectId, from: "projects", given };
    return { target, asked };
  });
}

/**
 * The run that the output dialog shows. openActionRunOutput makes one for each dialog it opens and
 * gives it another run while that dialog is open; the dialog draws what it holds.
 */
export class ShownRun {
  private run: { runId: string; name: string; seq: number };
  private readonly listeners = new Set<() => void>();

  constructor(runId: string, name: string) {
    this.run = { runId, name, seq: 0 };
  }

  /** For useSyncExternalStore. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The run, with a seq that is new for each run shown: the dialog draws it afresh. */
  readonly current = (): { runId: string; name: string; seq: number } => this.run;

  show(runId: string, name: string): void {
    this.run = { runId, name, seq: this.run.seq + 1 };
    for (const listener of this.listeners) listener();
  }
}

/** The open output dialog's run: gone as soon as the dialog closes, so an Open while it fades opens a new one. */
let shown: ShownRun | null = null;

/**
 * Shows a finished background run's output. Another run's asked for while one shows (a second failed
 * setup's toast, which goes once pressed and is the only way to its run) takes its place in the same
 * dialog; the same run again keeps it.
 */
export function openActionRunOutput(runId: string, name: string): void {
  if (shown) {
    if (shown.current().runId !== runId) shown.show(runId, name);
    // Busy: the one open stays, and gets the keyboard back from the toast.
    openDialog(ActionRunOutput, { run: shown }).catch(() => undefined);
    return;
  }
  const run = new ShownRun(runId, name);
  shown = run;
  const gone = () => {
    if (shown === run) shown = null;
  };
  openDialog(ActionRunOutput, { run }).then(gone, gone);
}
