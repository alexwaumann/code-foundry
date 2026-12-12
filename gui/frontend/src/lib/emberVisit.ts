import type { EmberTaskView } from "@/api/ember";
import { isWake, waitingThreads, workerAsks, workingThreads } from "./ember";
import { buildTurns, turnReply, type TimelineItem } from "./threadTimeline";

/** Stored only for the resident. No titles, prompts, replies or report text in web storage. */
export interface EmberVisit {
  end: string;
  tasks: Record<string, string>;
}

function progress(task: EmberTaskView): string {
  // An edit to an old result or a late report is not another completion.
  if (task.state === "done" || task.state === "cancelled") return [task.state, task.doneAtMs].join("/");
  const worker = task.thread;
  const reports = worker?.descendants.flatMap((d) => d.reportStatus ? [d.id + ":" + d.reportStatus] : []).sort().join(",") ?? "";
  return [task.state, task.updatedAtMs, task.doneAtMs, worker?.reportAtMs, reports].join("/");
}

export function visit(tasks: readonly EmberTaskView[], end: string): EmberVisit {
  return { end, tasks: Object.fromEntries(tasks.map((t) => [t.id, progress(t)])) };
}

/** One count per visible answer, even if several final text blocks followed the last tool. */
export function replyCount(items: readonly TimelineItem[]): number {
  return buildTurns(items).filter((turn) => {
    const ids = turnReply(turn);
    const wake = turn.user.length > 0 && turn.user.every((id) => isWake(turn.senders?.[id]?.from));
    return ids && turn.body.some((n) => n.type === "html" || (n.type === "text" && !(wake && n.quiet) && ids.includes(n.id)));
  }).length;
}

export function sinceVisit(before: EmberVisit, tasks: readonly EmberTaskView[], replies: number) {
  const changed = tasks.filter((t) => before.tasks[t.id] !== progress(t));
  const finished = changed.filter((t) => t.state === "done");
  const blocked = changed.filter((t) => t.state === "blocked");
  const other = changed.length - finished.length - blocked.length;
  const working = workingThreads(tasks);
  const summary = [
    blocked.length && `${String(blocked.length)} blocked`,
    finished.length && `${String(finished.length)} finished`,
    replies && `${String(replies)} new ${replies === 1 ? "reply" : "replies"}`,
    other && `${String(other)} ${other === 1 ? "task" : "tasks"} updated`,
    working && `${String(working)} ${working === 1 ? "thread" : "threads"} still working`,
  ].filter(Boolean).join(" · ");
  return replies || changed.length ? { summary, changed, replies } : null;
}

/** Only the board's first ten descendants are named. The Board can still show the lead for an unlisted question. */
export function nextDecision(tasks: readonly EmberTaskView[]) {
  const count = waitingThreads(tasks);
  if (!count) return null;
  for (const task of tasks) {
    const thread = task.thread;
    if (!thread || (task.state !== "doing" && task.state !== "blocked")) continue;
    const who = workerAsks(thread) ? thread : thread.descendants.find(workerAsks);
    if (who) {
      const question = who.statusReason.match(/^question:\s*(.+)/i)?.[1];
      return { count, task, worker: who.id, title: who.name || task.title, question };
    }
  }
  const task = tasks.find((t) => (t.state === "doing" || t.state === "blocked") && t.thread?.descendantsWaiting);
  return task ? { count, task, worker: "", title: task.title, question: undefined } : null;
}
