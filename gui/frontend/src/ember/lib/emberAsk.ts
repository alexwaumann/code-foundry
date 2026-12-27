import type { EmberTaskView } from "@/ember/api/ember";
import { threadsWaiting } from "./ember";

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
 * Every worker waiting on the user, once each, in board order (threadsWaiting, the Board's
 * walk): a task's own worker before its team (the board names a team's first ten). Done,
 * queued and cancelled tasks ask nothing.
 */
export function waitingAsks(tasks: readonly EmberTaskView[]): EmberAsk[] {
  return [...threadsWaiting(tasks).listed.values()].map(({ thread, task }) => ({
    worker: thread.id,
    title: thread.name || task.title,
    task,
    question: /^question:\s*(.+)/i.exec(thread.statusReason)?.[1] ?? "",
  }));
}

/** "1 question waiting", "3 questions waiting". */
export function waitingLabel(n: number): string {
  return `${String(n)} ${n === 1 ? "question" : "questions"} waiting`;
}
