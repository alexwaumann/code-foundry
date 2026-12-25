/**
 * Actions: per-project command lines run in a thread's (or a worktree's) terminal
 * tab. View models for the EventService action source and the action.* reads; generated
 * types stay inside src/api.
 */
import {
  ActionIcon,
  ActionRunMode,
  ActionRunState,
  ActionRunTrigger,
  type Action,
  type ActionEvent,
  type ActionRun,
  type ActionRunFinished,
} from "@/gen/codefoundry/v1/action_pb";
import type { ActionRun as ActionRunRecordJSON, ActionRunRecord, ProjectAction } from "@/pagelib/operations";
import type { DaemonConnection } from "./endpoint";
import { pageFailure } from "./pageFailure";
import { read } from "./reads";
import { ms } from "./timestamp";

/** The six icons, in the editor's order; the names action.add/edit's --icon takes. */
export const ACTION_ICONS = ["play", "test", "lint", "configure", "build", "debug"] as const;
export type ActionIconName = (typeof ACTION_ICONS)[number];

export interface ActionView {
  /** "a-" + 12 hex digits. */
  id: string;
  projectId: string;
  name: string;
  command: string;
  icon: ActionIconName;
  /** Runs open as a terminal tab (the GUI always runs them there). */
  inTerminal: boolean;
  /** Runs (in the background) when a new thread creates its worktree in the project. */
  onWorktreeCreate: boolean;
  /** 0-based order within the project. */
  position: number;
}

export type ActionRunModeView = "terminal" | "background" | "unknown";
export type ActionRunTriggerView = "user" | "worktree-create" | "unknown";

export interface ActionRunView {
  /** "r-" + 12 hex digits. */
  id: string;
  actionId: string;
  /** The action's name and command when the run started. */
  actionName: string;
  command: string;
  projectId: string;
  /** The owning thread; "" for a worktree's run. */
  threadId: string;
  worktreePath: string;
  mode: ActionRunModeView;
  /** The terminal of a terminal run; "" otherwise. */
  terminalId: string;
  running: boolean;
  /** Valid once it is not running: 128+signal when a signal ended it, -1 when its terminal went first. */
  exitCode: number;
  startedAtMs: number | null;
  finishedAtMs: number | null;
  trigger: ActionRunTriggerView;
  /** The TCP ports its processes listen on, ascending, while it runs; a run_updated brings a change. */
  ports: number[];
}

/** A run ended (once per run, after its last run_updated): what a toast needs. */
export interface ActionRunFinishedView {
  runId: string;
  actionId: string;
  actionName: string;
  projectId: string;
  threadId: string;
  exitCode: number;
  mode: ActionRunModeView;
  trigger: ActionRunTriggerView;
  terminalId: string;
}

export type ActionEventView =
  | { kind: "snapshot"; actions: ActionView[]; runs: ActionRunView[] }
  | { kind: "updated"; action: ActionView }
  | { kind: "removed"; id: string }
  | { kind: "runUpdated"; run: ActionRunView }
  | { kind: "runRemoved"; id: string }
  | { kind: "runFinished"; finished: ActionRunFinishedView };

const iconNames: Record<ActionIcon, ActionIconName> = {
  [ActionIcon.UNSPECIFIED]: "play",
  [ActionIcon.PLAY]: "play",
  [ActionIcon.TEST]: "test",
  [ActionIcon.LINT]: "lint",
  [ActionIcon.CONFIGURE]: "configure",
  [ActionIcon.BUILD]: "build",
  [ActionIcon.DEBUG]: "debug",
};

const modeNames: Record<ActionRunMode, ActionRunModeView> = {
  [ActionRunMode.UNSPECIFIED]: "unknown",
  [ActionRunMode.TERMINAL]: "terminal",
  [ActionRunMode.BACKGROUND]: "background",
};

const triggerNames: Record<ActionRunTrigger, ActionRunTriggerView> = {
  [ActionRunTrigger.UNSPECIFIED]: "unknown",
  [ActionRunTrigger.USER]: "user",
  [ActionRunTrigger.WORKTREE_CREATE]: "worktree-create",
};

export function toActionView(a: Action): ActionView {
  return {
    id: a.id,
    projectId: a.projectId,
    name: a.name,
    command: a.command,
    icon: iconNames[a.icon],
    inTerminal: a.inTerminal,
    onWorktreeCreate: a.onWorktreeCreate,
    position: a.position,
  };
}

export function toActionRunView(r: ActionRun): ActionRunView {
  return {
    id: r.id,
    actionId: r.actionId,
    actionName: r.actionName,
    command: r.command,
    projectId: r.projectId,
    threadId: r.threadId,
    worktreePath: r.worktreePath,
    mode: modeNames[r.mode],
    terminalId: r.terminalId,
    running: r.state === ActionRunState.RUNNING,
    exitCode: r.exitCode,
    startedAtMs: ms(r.startedAt),
    finishedAtMs: ms(r.finishedAt),
    trigger: triggerNames[r.trigger],
    ports: r.ports,
  };
}

export function toActionRunFinishedView(f: ActionRunFinished): ActionRunFinishedView {
  return {
    runId: f.runId,
    actionId: f.actionId,
    actionName: f.actionName,
    projectId: f.projectId,
    threadId: f.threadId,
    exitCode: f.exitCode,
    mode: modeNames[f.mode],
    trigger: triggerNames[f.trigger],
    terminalId: f.terminalId,
  };
}

export function toActionEventView(ev: ActionEvent): ActionEventView | null {
  const e = ev.event;
  switch (e.case) {
    case "snapshot":
      return { kind: "snapshot", actions: e.value.actions.map(toActionView), runs: e.value.runs.map(toActionRunView) };
    case "updated":
      return { kind: "updated", action: toActionView(e.value) };
    case "removedId":
      return { kind: "removed", id: e.value };
    case "runUpdated":
      return { kind: "runUpdated", run: toActionRunView(e.value) };
    case "runRemovedId":
      return { kind: "runRemoved", id: e.value };
    case "runFinished":
      return { kind: "runFinished", finished: toActionRunFinishedView(e.value) };
    default:
      return null;
  }
}

/** A run's persisted record (written when it starts; outlives a daemon restart). */
export interface ActionRunRecordView {
  runId: string;
  actionId: string;
  projectId: string;
  /** "" for a worktree's run. */
  threadId: string;
  mode: ActionRunModeView;
  trigger: ActionRunTriggerView;
  startedAtMs: number | null;
}

/** Why the card chose its action: the thread's last run, the project's, or the project's first action. */
export type ActionPickSourceView = "thread" | "project" | "first";

/** The action a thread's info card offers to run; null when the project has no actions. */
export interface ActionPickView {
  source: ActionPickSourceView;
  action: ActionView;
  /** The run that chose it; null with "first". */
  last: ActionRunRecordView | null;
}

const at = (iso: string | undefined): number | null => (iso ? Date.parse(iso) : null);

function fromRecord(r: ActionRunRecord): ActionRunRecordView {
  return {
    runId: r.runId, actionId: r.actionId, projectId: r.projectId, threadId: r.threadId ?? "", mode: r.mode, trigger: r.trigger,
    startedAtMs: at(r.startedAt),
  };
}

function fromAction(a: ProjectAction): ActionView {
  return {
    id: a.id, projectId: a.projectId, name: a.name, command: a.command, icon: a.icon, inTerminal: a.mode === "terminal",
    onWorktreeCreate: a.onWorktreeCreate, position: a.position,
  };
}

/** The action whose lastRun is the newest, with it; null when none ran. */
function newest(items: readonly ProjectAction[]): { action: ProjectAction; last: ActionRunRecord } | null {
  let best: { action: ProjectAction; last: ActionRunRecord } | null = null;
  for (const action of items) {
    const last = action.lastRun;
    if (last && (!best || (at(last.startedAt) ?? 0) > (at(best.last.startedAt) ?? 0))) best = { action, last };
  }
  return best;
}

/**
 * The action a thread's card offers: the one the user last started in the thread, else the one
 * they last started in the project (a worktree's run counts), else the project's first. A run
 * that a new worktree started is a setup step, which nobody reaches for again: it does not count.
 */
export async function getActionPick(projectId: string, threadId: string, conn?: DaemonConnection, signal?: AbortSignal): Promise<ActionPickView | null> {
  const [project, thread] = await Promise.all([
    read("action.list", { project: projectId, trigger: "user" }, { conn, signal }),
    threadId ? read("action.list", { project: projectId, thread: threadId, trigger: "user" }, { conn, signal }) : null,
  ]);
  const first = project.items[0];
  if (!first) return null;
  const inThread = thread && newest(thread.items);
  if (inThread) return { source: "thread", action: fromAction(inThread.action), last: fromRecord(inThread.last) };
  const inProject = newest(project.items);
  if (inProject) return { source: "project", action: fromAction(inProject.action), last: fromRecord(inProject.last) };
  return { source: "first", action: fromAction(first), last: null };
}

/** A run with its captured output (a background run's last 64 KiB). */
export interface ActionRunOutputView {
  run: ActionRunView;
  output: string;
  /** The output began earlier than what `output` holds. */
  truncated: boolean;
}

function fromRun(r: ActionRunRecordJSON): ActionRunView {
  return {
    id: r.id, actionId: r.actionId, actionName: r.actionName, command: r.command, projectId: r.projectId, threadId: r.threadId ?? "",
    worktreePath: r.worktreePath, mode: r.mode, terminalId: r.terminalId ?? "", running: r.state === "running", exitCode: r.exitCode ?? 0,
    startedAtMs: at(r.startedAt), finishedAtMs: at(r.endedAt), trigger: r.trigger, ports: r.ports,
  };
}

/** The most of a run's output that one read gives, all that the daemon keeps. */
const OUTPUT = 65_536;

/** One run (action.runs) with its output so far (action.output); null when the daemon no longer has it. */
export async function getActionRun(runId: string, conn?: DaemonConnection, signal?: AbortSignal): Promise<ActionRunOutputView | null> {
  try {
    const [runs, out] = await Promise.all([
      read("action.runs", { run: runId }, { conn, signal }),
      // A run in a terminal has its output there, and none here.
      read("action.output", { run: runId, limit: OUTPUT }, { conn, signal }).catch((err: unknown) => {
        if (pageFailure(err).code === "invalid") return null;
        throw err;
      }),
    ]);
    const run = runs.items[0];
    return run ? { run: fromRun(run), output: out?.text ?? "", truncated: (out?.start ?? 0) > 0 } : null;
  } catch (err) {
    if (pageFailure(err).code === "not-found") return null;
    throw err;
  }
}

/**
 * The run in action.run's result JSON (the run as action.runs has it): its id and terminal,
 * or null when the JSON holds no run.
 */
export function runFromResult(resultJson: string): { id: string; terminalId: string } | null {
  if (!resultJson) return null;
  try {
    const v = JSON.parse(resultJson) as { id?: unknown; terminalId?: unknown };
    if (typeof v.id !== "string" || !v.id) return null;
    return { id: v.id, terminalId: typeof v.terminalId === "string" ? v.terminalId : "" };
  } catch {
    return null;
  }
}
