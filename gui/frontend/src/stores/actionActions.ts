/**
 * What the GUI does with actions, always through the registry so the palette and the CLI
 * stay the one surface: action.run (a thread's header menu, a Projects row's menu, Rerun),
 * action.add / action.edit / action.remove (the editor), action.stop (Stop) and
 * terminal.remove (closing a finished run's tab, Rerun). Plus the toast for a failed
 * worktree-create run.
 */
import { notify } from "@/lib/notify";
import { runFromResult, type ActionRunFinishedView } from "@/api/actions";
import { invokeCommand, type UiContextView } from "@/api/command";
import { errorMessage } from "@/api/stream";
import { addArgs, editArgs, type ActionDraft } from "@/lib/actions";
import { ACTION_LABEL, ACTION_RUN_LABEL, PROJECT_LABEL, THREAD_LABEL, WORKTREE_LABEL } from "@/lib/termlabel";
import { useActionsStore } from "./actions";
import { answeredActionAsk, openActionRunOutput, useActionDialogStore } from "./actionDialog";
import { askedArgs } from "./askedDialog";
import { clearStopRequested, markStopRequested } from "./actionStops";
import { closeTerminal, focusTerminalTab, showTerminal } from "@/shell/terminalActions";
import { refreshCommands, runCommandForResult, useCommandsStore } from "./commands";
import { getUiContext, projectContext, worktreeContext } from "./context";
import { useThreadsStore } from "./threads";
import { useTerminalsStore } from "./terminals";
import { useUiStore } from "./ui";

/** Who a run belongs to: a thread or a worktree. */
export type ActionOwner = { kind: "thread"; threadId: string } | { kind: "worktree"; projectId: string; path: string };

/** The command context a run for `owner` is started in (action.run takes its owner from it). */
export function ownerContext(owner: ActionOwner): UiContextView {
  return owner.kind === "thread" ? getUiContext({ kind: "thread", id: owner.threadId }) : worktreeContext(owner.projectId, owner.path);
}

/**
 * action.run for `owner`, always in a terminal (--mode terminal: the GUI shows every run as a
 * tab; an action an agent made a background one still opens here). The daemon opens its tab,
 * and the keyboard goes into it. Quiet:
 * the tab is the feedback (a failure toasts). Resolves to the run's terminal id, or null.
 */
export async function runAction(actionId: string, owner: ActionOwner): Promise<string | null> {
  const res = await runCommandForResult("action.run", { action: actionId, mode: "terminal" }, { ctx: ownerContext(owner), quiet: true });
  const run = res === null ? null : runFromResult(res.resultJson);
  if (!run?.terminalId) return null;
  void focusTerminalTab(run.terminalId);
  return run.terminalId;
}

/** The owner an action run's terminal belongs to, from its labels; null when it is not one. */
export function ownerOfTerminal(labels: Readonly<Record<string, string>>): ActionOwner | null {
  const thread = labels[THREAD_LABEL];
  if (thread) return { kind: "thread", threadId: thread };
  const projectId = labels[PROJECT_LABEL] ?? "";
  const path = labels[WORKTREE_LABEL] ?? "";
  return projectId && path ? { kind: "worktree", projectId, path } : null;
}

/**
 * Stop: action.stop for the run in an action's terminal, which kills the terminal and keeps it. The tab reads "Stopping…" until the
 * run exits (SIGHUP, then SIGKILL after the daemon's grace period when the command ignores
 * it), then "Stopped" with Rerun; the tab stays. A stop that fails on a running terminal goes
 * back to Running.
 * True when the kill went through.
 */
export async function stopActionRun(terminalId: string): Promise<boolean> {
  const run = useTerminalsStore.getState().byId[terminalId]?.labels[ACTION_RUN_LABEL] ?? "";
  if (!run) return false;
  markStopRequested(terminalId);
  try {
    await invokeCommand("action.stop", getUiContext(), { run });
    return true;
  } catch (err) {
    if (useTerminalsStore.getState().byId[terminalId]?.state === "exited") return false;
    clearStopRequested(terminalId);
    const title = useCommandsStore.getState().commands.find((c) => c.name === "action.stop")?.title ?? "Stop Action Run";
    notify({ level: "error", title: `${title} failed`, description: errorMessage(err) });
    return false;
  } finally {
    void refreshCommands();
  }
}

/** action.stop for a run without a terminal: SIGTERM, then SIGKILL after the daemon's grace. True when it went through. */
export async function stopBackgroundRun(runId: string): Promise<boolean> {
  return (await runCommandForResult("action.stop", { run: runId }, { quiet: true })) !== null;
}

/** Tabs whose Rerun is in flight: the button stays until the old tab closes, so a double click must not run twice. */
const rerunning = new Set<string>();

/**
 * Rerun: the same action again for the same owner (a terminal runs one process, so there
 * is no restart in place), then the old tab closes. Run first: if the run fails (the action
 * was deleted meanwhile), the old tab and its output stay. A second Rerun of the same tab
 * while one is in flight does nothing.
 */
export async function rerunAction(terminalId: string): Promise<string | null> {
  const t = useTerminalsStore.getState().byId[terminalId];
  const actionId = t?.labels[ACTION_LABEL] ?? "";
  const owner = t ? ownerOfTerminal(t.labels) : null;
  if (!actionId || owner === null || rerunning.has(terminalId)) return null;
  rerunning.add(terminalId);
  try {
    const id = await runAction(actionId, owner);
    if (id !== null) await closeTerminal(terminalId);
    return id;
  } finally {
    rerunning.delete(terminalId);
  }
}

/**
 * Save in the editor: action.add for a new action of `projectId`, action.edit (changed
 * fields only) for an existing one. Resolves to null on success (also when nothing
 * changed) or the daemon's refusal, which the editor shows in place (no toast).
 */
export async function saveAction(target: { projectId: string; actionId?: string }, draft: ActionDraft): Promise<string | null> {
  let args: Record<string, string> | null;
  let name: string;
  if (target.actionId === undefined) {
    name = "action.add";
    args = addArgs(target.projectId, draft);
  } else {
    const a = useActionsStore.getState().byId[target.actionId];
    if (!a) return "This action was deleted meanwhile.";
    name = "action.edit";
    args = editArgs(a, draft);
    // A caller that waits gets the action as it is: its name again changes nothing.
    if (args === null && useActionDialogStore.getState().asked) args = { action: a.id, name: a.name, project: a.projectId };
    if (args === null) return null;
  }
  const failed = { message: "Could not save the action." };
  // With the ask of a caller that waits, this run is its answer.
  const { asked, editor } = useActionDialogStore.getState();
  const mode = asked && editor?.given?.mode;
  const res = await runCommandForResult(name, { ...args, ...(mode && { mode }), ...askedArgs(asked) }, {
    ctx: projectContext(target.projectId),
    quiet: true,
    onError: (m) => {
      failed.message = m;
    },
    expected: () => true,
  });
  if (res !== null) answeredActionAsk(asked);
  return res === null ? failed.message : null;
}

/** Delete in the editor: action.remove. Resolves to null, or the daemon's refusal. */
export async function deleteAction(actionId: string, projectId: string): Promise<string | null> {
  const failed = { message: "Could not delete the action." };
  const res = await runCommandForResult("action.remove", { action: actionId, project: projectId }, {
    ctx: projectContext(projectId),
    quiet: true,
    onError: (m) => {
      failed.message = m;
    },
    expected: () => true,
  });
  return res === null ? failed.message : null;
}

/** The failed setup run's toast description (its title is "Setup action failed"). */
export function setupFailedMessage(f: Pick<ActionRunFinishedView, "actionName" | "exitCode">): string {
  return `${f.actionName} exited with code ${String(f.exitCode)}.`;
}

/**
 * A failed worktree-create run's Open: select its thread, then its tab when the run had a
 * terminal, else (the daemon runs setup in the background) its captured output.
 */
export function openFailedRun(f: Pick<ActionRunFinishedView, "runId" | "threadId" | "terminalId" | "actionName">): void {
  if (f.terminalId && f.terminalId in useTerminalsStore.getState().byId) {
    void showTerminal(f.terminalId);
    return;
  }
  if (f.threadId && f.threadId in useThreadsStore.getState().byId) useUiStore.getState().select({ kind: "thread", id: f.threadId });
  openActionRunOutput(f.runId, f.actionName);
}

/**
 * run_finished (stores/events.ts): a worktree-create action that exited non-zero toasts
 * "Setup action failed" ("X exited with code N.") with Open. Other runs finish quietly (their tab shows it).
 * The toast stays until dismissed (× or Open), like a failed git op's: setup runs in the
 * background with no tab, so it is the only sign the run failed.
 */
export function onActionRunFinished(f: ActionRunFinishedView): void {
  if (f.trigger !== "worktree-create" || f.exitCode === 0) return;
  notify({
    level: "error",
    id: `action-run-${f.runId}`,
    title: "Setup action failed",
    description: setupFailedMessage(f),
    sticky: true,
    action: {
      label: "Open",
      onClick: () => {
        openFailedRun(f);
      },
    },
  });
}
