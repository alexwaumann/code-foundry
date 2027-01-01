/**
 * EmberService: Ember's status and task board as view models. The board is read-only
 * here: Ember changes it through the `ember.*` commands.
 */
import { EmberService, EmberTaskState, type EmberBoard, type EmberStatus, type EmberTask, type EmberTaskDescendant, type EmberTaskThread, type EmberTimer } from "@/gen/codefoundry/v1/ember_pb";
import { toFollowUps, type EmberFollowUpProposalView, type EmberFollowUpView } from "./emberFollowUps";
import { daemon, type DaemonConnection } from "@/api/endpoint";
import { HEARTBEAT, type Heartbeat } from "@/api/stream";
import { needsOf, reportStatusMap, stateMap, statusMap, toThreadSetupView, type ThreadNeedView, type ThreadReportStatusView, type ThreadSetupView, type ThreadStateView, type ThreadStatusView } from "@/api/threads";
import { ms } from "@/api/timestamp";

export type EmberTaskStateView = "todo" | "doing" | "blocked" | "done" | "cancelled";

/** A task's worker thread as the board derives it (the daemon's snapshot of it). */
export interface EmberTaskThreadView {
  id: string;
  name: string;
  state: ThreadStateView;
  status: ThreadStatusView;
  statusReason: string;
  /** Its latest report (thread report), null when it has none. */
  reportStatus: ThreadReportStatusView | null;
  reportSummary: string;
  reportAtMs: number | null;
  createdAtMs: number | null;
  lastActivityAtMs: number | null;
  archived: boolean;
  /** Saved for later (a snooze with no wake time). */
  saved: boolean;
  /** The thread was removed: only the task remembers it. */
  removed: boolean;
  /** Its team (the threads below it, not archived; open tasks only): how many work, wait on the user, and are. */
  descendantsWorking: number;
  descendantsWaiting: number;
  descendantsTotal: number;
  /** The first ten of them, in tree order. */
  descendants: readonly EmberTaskDescendantView[];
  /** Thread.setup; null without one. */
  setup: ThreadSetupView | null;
  /** As ThreadView's: what it needs the user for, and whether that waits for an answer. */
  needs?: ThreadNeedView;
  needsAnswer?: true;
}

/** A thread below a task's worker thread (a lead's worker). */
export interface EmberTaskDescendantView {
  id: string;
  name: string;
  state: ThreadStateView;
  status: ThreadStatusView;
  statusReason: string;
  reportStatus: ThreadReportStatusView | null;
  reportSummary: string;
  lastActivityAtMs: number | null;
  /** 1: a thread the task's thread created. */
  depth: number;
  /** As ThreadView's. */
  needs?: ThreadNeedView;
  needsAnswer?: true;
}

export interface EmberTaskView {
  /** "t-" and 8 hex digits. */
  id: string;
  title: string;
  detail: string;
  state: EmberTaskStateView;
  /** The parent task (one level); "" for a top-level task. */
  parentId: string;
  /** The worker thread; "" when the task has none. */
  threadId: string;
  /** Why it is done, cancelled or blocked. */
  outcome: string;
  /** The branch its worker pushed (ember task done --branch); "" for none. */
  branch: string;
  position: number;
  createdAtMs: number | null;
  updatedAtMs: number | null;
  doneAtMs: number | null;
  thread: EmberTaskThreadView | null;
  /**
   * Its current result's picture: the saved version and path of the image its card shows, and
   * its size, so that the card keeps its space before the bytes come; null without one.
   */
  picture: EmberPictureView | null;
}

export interface EmberCountsView {
  todo: number;
  doing: number;
  blocked: number;
  done: number;
  cancelled: number;
}

export interface EmberStatusView {
  enabled: boolean;
  /** The resident thread; "" while Ember has none yet. */
  threadId: string;
  epoch: number;
  consolidating: boolean;
  counts: EmberCountsView;
}

/** One of Ember's pending timers (a timer wake subscription of its thread). */
export interface EmberTimerView {
  /** The subscription id: thread.unsubscribe takes it. */
  id: string;
  /** When it fires next: a one-shot's time, a repeating timer's next slot. */
  nextAtMs: number | null;
  /** A repeating timer's interval ("2m", "1h30m"); "" for a one-shot. */
  every: string;
  /** Why Ember set it (thread subscribe --note); "" for none. */
  note: string;
}

/** An explicit group of work anchored to a delivered message in the resident chat. */
export interface EmberRequestView {
  id: string;
  title: string;
  /** The original user ThreadItemView.id. */
  itemId: string;
  /** Top-level tasks. Each includes its whole group. */
  taskIds: readonly string[];
  followupIds: readonly string[];
  decisionIds: readonly string[];
  createdAtMs: number | null;
  updatedAtMs: number | null;
}

/** The whole board: what WatchBoard sends first and again on every change. */
export interface EmberBoardView {
  resetId?: string;
  status: EmberStatusView;
  /** Most recently touched first. */
  requests?: readonly EmberRequestView[];
  followUps?: readonly EmberFollowUpView[];
  followUpProposals?: readonly EmberFollowUpProposalView[];
  followUpError?: string;
  /** In board order. */
  tasks: readonly EmberTaskView[];
  /** Soonest first. */
  timers: readonly EmberTimerView[];
}

const stateViews: Readonly<Partial<Record<number, EmberTaskStateView>>> = {
  [EmberTaskState.UNSPECIFIED]: "todo",
  [EmberTaskState.TODO]: "todo",
  [EmberTaskState.DOING]: "doing",
  [EmberTaskState.BLOCKED]: "blocked",
  [EmberTaskState.DONE]: "done",
  [EmberTaskState.CANCELLED]: "cancelled",
};

function toTaskThreadView(t: EmberTaskThread): EmberTaskThreadView {
  return {
    id: t.id,
    name: t.name,
    state: stateMap[t.state],
    status: statusMap[t.status],
    statusReason: t.statusReason,
    reportStatus: reportStatusMap[t.reportStatus] ?? null,
    reportSummary: t.reportSummary,
    reportAtMs: ms(t.reportAt),
    createdAtMs: ms(t.createdAt),
    lastActivityAtMs: ms(t.lastActivityAt),
    archived: t.archived,
    saved: t.saved,
    removed: t.removed,
    descendantsWorking: t.descendantsWorking,
    descendantsWaiting: t.descendantsWaiting,
    descendantsTotal: t.descendantsTotal,
    descendants: t.descendants.map(toDescendantView),
    setup: toThreadSetupView(t.setup),
    ...needsOf(t),
  };
}

function toDescendantView(d: EmberTaskDescendant): EmberTaskDescendantView {
  return {
    id: d.id,
    name: d.name,
    state: stateMap[d.state],
    status: statusMap[d.status],
    statusReason: d.statusReason,
    reportStatus: reportStatusMap[d.reportStatus] ?? null,
    reportSummary: d.reportSummary,
    lastActivityAtMs: ms(d.lastActivityAt),
    depth: d.depth,
    ...needsOf(d),
  };
}

export interface EmberPictureView {
  version: number;
  path: string;
  width: number;
  height: number;
}

export function toEmberTaskView(t: EmberTask): EmberTaskView {
  return {
    id: t.id,
    title: t.title,
    detail: t.detail,
    // A state a newer daemon added reads as todo, as the daemon's own store does.
    state: stateViews[t.state] ?? "todo",
    parentId: t.parentId,
    threadId: t.threadId,
    outcome: t.outcome,
    branch: t.branch,
    position: t.position,
    createdAtMs: ms(t.createdAt),
    updatedAtMs: ms(t.updatedAt),
    doneAtMs: ms(t.doneAt),
    thread: t.thread ? toTaskThreadView(t.thread) : null,
    // Without a size there is no box to keep, and a picture would move what is under it.
    picture: t.picture && t.picture.width > 0 && t.picture.height > 0 ?
      { version: t.picture.version, path: t.picture.path, width: t.picture.width, height: t.picture.height } : null,
  };
}

export function toEmberStatusView(s: EmberStatus | undefined): EmberStatusView {
  const c = s?.counts;
  return {
    enabled: s?.enabled ?? false,
    threadId: s?.threadId ?? "",
    epoch: s?.epoch ?? 0,
    consolidating: s?.consolidating ?? false,
    counts: { todo: c?.todo ?? 0, doing: c?.doing ?? 0, blocked: c?.blocked ?? 0, done: c?.done ?? 0, cancelled: c?.cancelled ?? 0 },
  };
}

export function toEmberTimerView(t: EmberTimer): EmberTimerView {
  return { id: t.id, nextAtMs: ms(t.nextAt), every: t.every, note: t.note };
}

export function toEmberBoardView(b: EmberBoard): EmberBoardView {
  return {
    status: toEmberStatusView(b.status),
    ...toFollowUps(b),
    resetId: b.resetId,
    requests: b.requests.map((r) => ({
      id: r.id, title: r.title, itemId: r.itemId, taskIds: r.taskIds, followupIds: r.followupIds, decisionIds: r.decisionIds,
      createdAtMs: ms(r.createdAt), updatedAtMs: ms(r.updatedAt),
    })),
    tasks: b.tasks.map(toEmberTaskView),
    timers: b.timers.map(toEmberTimerView),
  };
}

/**
 * EmberService.WatchBoard: the whole board, then again on every change, and HEARTBEAT for
 * a heartbeat (a message with no board), which arms runStream's liveness watchdog.
 */
export async function* watchEmberBoard(signal: AbortSignal, conn: DaemonConnection = daemon): AsyncGenerator<EmberBoardView | Heartbeat> {
  const c = await conn.client(EmberService);
  for await (const b of c.watchBoard({}, { signal })) yield b.heartbeat ? HEARTBEAT : toEmberBoardView(b);
}
