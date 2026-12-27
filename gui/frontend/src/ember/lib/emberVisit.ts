import type { EmberTaskView } from "@/ember/api/ember";
import { isWake, waitingThreads, workerAsks } from "./ember";
import type { Interruptions } from "./emberAttention";
import { buildTurns, turnReply, type TimelineItem } from "@/lib/threadTimeline";

export function checkpointKey(id: string): string {
  return "code-foundry.ember-visit.v1." + id;
}

/** Stored only for the resident. No titles, prompts, replies or report text in web storage. */
export interface EmberVisit {
  end: string;
  tasks: Record<string, string>;
  /** When the user left (absent in a visit stored before it was kept). */
  at?: number;
}

function progress(task: EmberTaskView): string {
  // An edit to an old result or a late report is not another completion.
  if (task.state === "done" || task.state === "cancelled") return [task.state, task.doneAtMs].join("/");
  const worker = task.thread;
  const reports = worker?.descendants.flatMap((d) => d.reportStatus ? [d.id + ":" + d.reportStatus] : []).sort().join(",") ?? "";
  return [task.state, task.updatedAtMs, task.doneAtMs, worker?.reportAtMs, reports].join("/");
}

export function visit(tasks: readonly EmberTaskView[], end: string, at?: number): EmberVisit {
  return { end, tasks: Object.fromEntries(tasks.map((t) => [t.id, progress(t)])), ...(at !== undefined && { at }) };
}

/** One count per visible answer, even if several final text blocks followed the last tool. */
export function replyCount(items: readonly TimelineItem[]): number {
  return buildTurns(items).filter((turn) => {
    const ids = turnReply(turn);
    const wake = turn.user.length > 0 && turn.user.every((id) => isWake(turn.senders?.[id]?.from));
    return ids && turn.body.some((n) => n.type === "html" || (n.type === "text" && !(wake && n.quiet) && ids.includes(n.id)));
  }).length;
}

/** The board nests one level. Use its parent as the link for finished pieces,
 * but never call that parent finished until Ember actually closes it. Keep
 * blockers and cancellations separate, even among a batch of completed tasks. */
function groupUpdates(tasks: readonly EmberTaskView[], before: EmberVisit, mode: Interruptions) {
  // Never present an old outcome as new when only a subtask changed.
  const parents = new Map<string, EmberTaskView>();
  const delta: EmberTaskView[] = [];
  for (const t of tasks) {
    const changed = before.tasks[t.id] !== progress(t);
    if (!t.parentId && (changed || t.state === "doing" || t.state === "todo")) parents.set(t.id, t);
    if (changed) delta.push(t);
  }
  const rows = new Map<string, { task: EmberTaskView; subtasks: number }>();
  for (const t of delta) {
    if (mode === "decisions" && (t.state === "doing" || t.state === "todo")) continue;
    const parent = mode !== "frequent" && t.state === "done" && t.parentId ? parents.get(t.parentId) : undefined;
    const task = parent ?? t;
    const row = rows.get(task.id) ?? { task, subtasks: 0 };
    if (parent) row.subtasks++;
    rows.set(task.id, row);
  }
  const priority = { blocked: 0, done: 1, cancelled: 2, doing: 3, todo: 3 };
  return [...rows.values()].sort((a, b) => priority[a.task.state] - priority[b.task.state]);
}

export function sinceVisit(before: EmberVisit, tasks: readonly EmberTaskView[], replies: number, mode: Interruptions = "grouped") {
  const changed = groupUpdates(tasks, before, mode);
  const finished = changed.filter(({ task }) => task.state === "done");
  const blocked = changed.filter(({ task }) => task.state === "blocked");
  const pieces = changed.reduce((n, row) => n + (row.task.state === "done" ? 0 : row.subtasks), 0);
  const other = changed.filter(({ task, subtasks }) => !subtasks && task.state !== "done" && task.state !== "blocked").length;
  // What changed with the work, for the line drawn above the new replies: no reply count
  // (they follow it) and no count of threads still at work (that is no change).
  const work = [
    blocked.length && `${String(blocked.length)} blocked`,
    finished.length && `${String(finished.length)} finished`,
    pieces && `${String(pieces)} ${pieces === 1 ? "subtask" : "subtasks"} finished`,
    other && `${String(other)} ${other === 1 ? "task" : "tasks"} updated`,
  ].filter(Boolean).join(" · ");
  return replies || changed.length ? { work, changed, replies } : null;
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
