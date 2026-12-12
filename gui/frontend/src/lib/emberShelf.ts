import type { EmberBoardView, EmberRequestView, EmberTaskView } from "@/api/ember";
import type { ThreadItemView } from "@/api/thread";
import type { EmberFollowUpView } from "@/api/emberFollowUps";
import { followUpStatus } from "./emberFollowUps";
import { workingThreads } from "./ember";
import { resultKey, reviewIndex } from "./emberReviewDecision";
import { nextDecision } from "./emberVisit";

export const shelfLabels = {
  needs: "Needs you",
  blocked: "Blocked",
  working: "Working",
  doing: "In progress",
  queued: "Queued",
  ready: "Ready to review",
  changes: "Changes requested",
  reviewed: "Reviewed",
  cancelled: "Canceled",
};

export interface ShelfEntry {
  request: EmberRequestView;
  tasks: readonly EmberTaskView[];
  lead: EmberTaskView | undefined;
  followUps: readonly EmberFollowUpView[];
  status: keyof typeof shelfLabels;
  decision: ReturnType<typeof nextDecision>;
}

/** Group only explicit links. A worker, a subtask and its parent all share the
 * same destination. A request can own several independent top-level results. */
export function shelfEntries(board: EmberBoardView, messages: readonly ThreadItemView[], now: number, focused?: string) {
  const reviews = reviewIndex(messages);
  const groups = new Map<string, EmberTaskView[]>();
  for (const task of board.tasks) {
    const id = task.parentId || task.id;
    const group = groups.get(id) ?? [];
    group.push(task);
    groups.set(id, group);
  }
  const entries: ShelfEntry[] = [];
  const live = new Map<string, EmberFollowUpView[]>();
  for (const f of board.followUps ?? []) {
    const state = followUpStatus(f, now);
    if (state === "scheduled" || state === "canceled" || state === "archived") continue;
    const list = live.get(f.requestId) ?? [];
    list.push(f);
    live.set(f.requestId, list);
  }
  for (const request of board.requests ?? []) {
    const tasks = request.taskIds.flatMap((id) => groups.get(id) ?? []);
    const roots = tasks.filter((t) => !t.parentId);
    const decision = nextDecision(tasks);
    const blocked = tasks.find((t) => t.state === "blocked");
    const doing = tasks.find((t) => t.state === "doing");
    const queued = tasks.find((t) => t.state === "todo");
    const verdict = (t: EmberTaskView) => {
      const review = reviews.get(resultKey(t));
      return review?.queued ? undefined : review?.action;
    };
    const ready = roots.find((t) => t.state === "done" && (t.doneAtMs ?? 0) > now - 86_400_000 && verdict(t) !== "approve");
    const current = decision?.task ?? blocked ?? doing ?? queued ?? ready;
    const followUps = live.get(request.id) ?? [];
    if (!current && !followUps.length && request.itemId !== focused) continue;
    const lead = current ? roots.find((t) => t.id === (current.parentId || current.id)) : roots[0];
    if (!lead && !followUps.length) continue;
    const needs = followUps.some((f) => f.state === "needs" || f.state === "missed");
    const status = decision || needs ? "needs" : blocked ? "blocked" : followUps.some((f) => f.state === "running") ? "working" : doing ? (workingThreads(tasks) ? "working" : "doing")
      : queued ? "queued" : ready ? (verdict(ready) === "changes" ? "changes" : "ready")
      : followUps.length ? "ready" : lead?.state === "cancelled" ? "cancelled" : lead && verdict(lead) === "approve" ? "reviewed" : "ready";
    entries.push({ request, tasks, lead, status, decision, followUps });
  }
  // Board order is last activity. Keep requests anchored in conversation order
  // even when a worker reports or a user replies to an earlier request.
  return entries.sort((a, b) => (a.request.createdAtMs ?? 0) - (b.request.createdAtMs ?? 0) || a.request.id.localeCompare(b.request.id));
}

/** Pin an open quick look and Focus first, then questions and ongoing work.
 * Priority only affects which four fit. Never re-sort those four by activity. */
export function shelfSlots(entries: readonly ShelfEntry[], focused?: string, peek?: string) {
  if (entries.length <= 4) return { visible: entries, more: [] };
  const rank = (entry: ShelfEntry) => {
    if (entry.request.itemId === focused || entry.request.itemId === peek) return 0;
    if (entry.status === "needs") return 1;
    if (entry.status === "blocked") return 2;
    return entry.status === "ready" || entry.status === "changes" ? 4 : 3;
  };
  const selected = new Set([...entries].sort((a, b) => rank(a) - rank(b)).slice(0, 4));
  return { visible: entries.filter((entry) => selected.has(entry)), more: entries.filter((entry) => !selected.has(entry)) };
}

/** A return to Main chat can mention a newly finished request exactly once,
 * without turning a worker report or an edit to an outcome into a completion. */
export function completedDuringFocus(before: readonly ShelfEntry[], after: readonly ShelfEntry[], visited: ReadonlySet<string>) {
  const previous = new Map(before.flatMap((row) => row.tasks.map((t) => [t.id, t] as const)));
  return after.filter(({ request, status, tasks }) => status === "ready" && !visited.has(request.itemId) && tasks.some((task) => {
    const old = previous.get(task.id);
    return !task.parentId && task.state === "done" && old && (old.state !== "done" || old.doneAtMs !== task.doneAtMs);
  })).map((entry) => entry.request.itemId);
}
