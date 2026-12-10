/**
 * The daemon's waiting overlay (internal/store/thread/waiting.go, waiting_reminder.go): a
 * thread whose own (raw) status is a plainly ended turn, needs attention "finished" or idle
 * "at prompt", shows idle "waiting on …" while something will wake it without the user: a
 * target of its settled, idle or attention thread subscriptions that is pending, a wake
 * queued to it, or its own background subagent runs, background shells and due wake (only
 * while its process runs). A target is pending while it is not settled, or while it waits
 * itself. The end of a turn a timer wake started keeps "finished" (the reminder).
 */
import { ThreadState, ThreadStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { waitingReason } from "./liveCount";

/** A status, its reason and when it was set. */
export interface StatusVal {
  status: ThreadStatus;
  reason: string;
  at: Date;
}

/** IsWaitingReason. */
export const isWaitingReason = (reason: string) => reason === "waiting" || reason.startsWith("waiting on ");

/** shownWaiting: a shown status that is the overlay. */
export const shownWaiting = (status: ThreadStatus, reason: string) => status === ThreadStatus.IDLE && isWaitingReason(reason);

/** canWait: a raw status the overlay may replace. */
export const canWait = (status: ThreadStatus, reason: string) => (status === ThreadStatus.NEEDS_ATTENTION && reason === "finished") || (status === ThreadStatus.IDLE && reason === "at prompt");

/** Meets(CondSettled) on a raw status (subscriptions.go): idle now, or needs attention. */
function settled(status: ThreadStatus, state: ThreadState): boolean {
  if (status === ThreadStatus.NEEDS_ATTENTION) return true;
  if (state === ThreadState.STARTING) return false;
  if (status === ThreadStatus.IDLE || status === ThreadStatus.ERROR) return true;
  return status === ThreadStatus.UNSPECIFIED && state === ThreadState.DISCONNECTED;
}

/** What the rule reads of the world. */
export interface WaitWorld {
  /** The thread's raw status, state and facts; undefined for none. */
  thread(id: string): { raw: StatusVal; state: ThreadState; archived: boolean; createdBy: string; reminder: boolean } | undefined;
  /** ownWork: background subagent runs and shells running, and a due wake; none unless connected. */
  ownWork(id: string): { agents: number; shells: number; wake: boolean };
  /** waitTargets: the thread targets of its settled, idle or attention subscriptions, each once. */
  waitTargets(id: string): string[];
  /** wakeQueued: a wake to it waits in its queue. */
  wakeQueued(id: string): boolean;
}

/** Waiting.Reason for what a waiting thread waits on; undefined when it does not wait (waitingLocked). */
export function waitingOf(w: WaitWorld, id: string): string | undefined {
  const t = w.thread(id);
  if (!t || t.archived || !canWait(t.raw.status, t.raw.reason)) return undefined;
  // reminderShows: a timer's turn ended needs attention, waiting or not.
  if (t.reminder && t.raw.status === ThreadStatus.NEEDS_ATTENTION && t.raw.reason === "finished") return undefined;
  const own = w.ownWork(id);
  let children = 0;
  let threads = 0;
  for (const target of w.waitTargets(id)) {
    if (!pending(w, target, new Set([id]))) continue;
    if (w.thread(target)?.createdBy === id) children++;
    else threads++;
  }
  const wake = own.wake || w.wakeQueued(id);
  if (children + threads + own.agents + own.shells === 0 && !wake) return undefined;
  return waitingReason({ children, threads, subagents: own.agents, shells: own.shells });
}

/** pendingLocked: thread id will wake its subscribers. */
function pending(w: WaitWorld, id: string, seen: Set<string>): boolean {
  const t = w.thread(id);
  if (!t || t.archived || seen.has(id)) return false;
  if (!settled(t.raw.status, t.state)) return true;
  if (!canWait(t.raw.status, t.raw.reason)) return false;
  seen.add(id);
  const own = w.ownWork(id);
  if (own.agents + own.shells > 0 || own.wake || w.wakeQueued(id)) return true;
  return w.waitTargets(id).some((x) => pending(w, x, seen));
}

/** stream_status.go Status: what the wake limit shows over (a turn's end, a woken snooze, the prompt), not work or a question. */
export function wakeLimitShows(status: ThreadStatus, reason: string): boolean {
  return (status === ThreadStatus.IDLE && reason === "at prompt") || (status === ThreadStatus.NEEDS_ATTENTION && (reason === "finished" || reason === "snooze ended"));
}
