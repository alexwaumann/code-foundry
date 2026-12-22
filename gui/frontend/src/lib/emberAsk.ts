import type { EmberTaskView } from "@/api/ember";
import { workerAsks } from "./ember";

/** A worker waiting on the user's answer: its thread, the task it works on, and the question the board knows of. */
export interface EmberAsk {
  /** The waiting thread: the task's worker or one of its team. */
  worker: string;
  /** Its name, else the task's title. */
  title: string;
  task: EmberTaskView;
  /** The board's hint ("question: …" in the worker's status); the worker's own request is the real one. */
  question: string;
}

/**
 * Every worker waiting on the user, once each, in board order: a task's own worker before
 * its team (the board names a team's first ten). Done, queued and cancelled tasks ask nothing.
 */
export function waitingAsks(tasks: readonly EmberTaskView[]): EmberAsk[] {
  const out: EmberAsk[] = [];
  const seen = new Set<string>();
  for (const task of tasks) {
    const thread = task.thread;
    if (!thread || (task.state !== "doing" && task.state !== "blocked")) continue;
    for (const who of [thread, ...thread.descendants]) {
      if (seen.has(who.id) || !workerAsks(who)) continue;
      seen.add(who.id);
      out.push({ worker: who.id, title: who.name || task.title, task, question: /^question:\s*(.+)/i.exec(who.statusReason)?.[1] ?? "" });
    }
  }
  return out;
}

/** "1 question waiting", "3 questions waiting". */
export function waitingLabel(n: number): string {
  return `${String(n)} ${n === 1 ? "question" : "questions"} waiting`;
}
