import type { EmberTaskView } from "@/ember/api/ember";
import { unclosedWords, waitingThreads, workerRows } from "./ember";

export type LiveTone = "needs" | "blocked" | "working" | "queued" | "done" | "cancelled";

/**
 * A live line's short status for a task family (the task and its pieces): "Needs you"
 * while a worker waits on the user, the worker's own progress report while it works
 * ("31 of 42 PRs written up"), else the state in a word.
 */
export function liveStatus(task: EmberTaskView, family: readonly EmberTaskView[]): { tone: LiveTone; label: string } {
  if ((task.state === "doing" || task.state === "blocked") && waitingThreads(family) > 0) return { tone: "needs", label: "Needs you" };
  switch (task.state) {
    case "done":
      return { tone: "done", label: "Done" };
    case "cancelled":
      return { tone: "cancelled", label: "Canceled" };
    case "blocked":
      return { tone: "blocked", label: "Blocked" };
    case "todo":
      return { tone: "queued", label: "Queued" };
    case "doing": {
      // The worker's report as its card reads it: thread ids in it named.
      const own = workerRows({ task, subtasks: family.filter((t) => t.parentId === task.id) })[0]?.meta;
      const report = task.thread?.reportStatus === "progress" && task.thread.reportSummary && own?.tone === "muted" ? own.text : "";
      return { tone: "working", label: unclosedWords(task, family) || report || "Working" };
    }
  }
}
