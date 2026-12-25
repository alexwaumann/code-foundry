/**
 * Where a readiness row's thread task goes (pr.task), as the daemon says it (pr.get's work for the
 * thread that asks, internal/command/prwork.go): the row's verb, the default target and the ▾
 * menu's targets. The window only names them; which thread gets a task is the daemon's.
 */
import type { PullRequestDetailView } from "@/api/gh";
import type { WorkPlaceView, WorkRouteView } from "@/api/prWork";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import type { TaskKind } from "./readiness";
import { sameLogin } from "./review";

/** The button's verb per task: "Fix in this thread". */
export const TASK_VERBS: Readonly<Record<TaskKind, string>> = {
  checks: "Fix",
  changes: "Address",
  conversations: "Address",
  conflicts: "Resolve",
  behind: "Update",
  review: "Review",
};

/** What the task asks of the thread: the target menu's heading. */
export const TASK_TITLES: Readonly<Record<TaskKind, string>> = {
  checks: "Fix the failing checks",
  changes: "Address the requested changes",
  conversations: "Address the unresolved conversations",
  conflicts: "Resolve the conflicts",
  behind: "Bring the branch up to date",
  review: "Review it (read-only, nothing is submitted)",
};

/** A task that pushes to the head branch: every kind but review. */
export const pushes = (kind: TaskKind): boolean => kind !== "review";

/**
 * The verb a row's task button shows, or null for no button: no task, a pull request that
 * is not open, or a task that pushes for a viewer who cannot (neither write access nor the
 * author). A fork the viewer cannot push to is the daemon's to refuse (its error toasts).
 */
export function taskVerb(task: TaskKind | null, d: Pick<PullRequestDetailView, "viewerCanUpdate"> & { pullRequest: { state: string; author: string } }, viewer: string): string | null {
  if (task === null || d.pullRequest.state !== "open") return null;
  if (pushes(task) && !d.viewerCanUpdate && !sameLogin(d.pullRequest.author, viewer)) return null;
  return TASK_VERBS[task];
}

/**
 * Where a task goes: the thread that asks, another thread that links the pull request, or a
 * new thread; or, for a review already on the head, opening its thread (no task is sent).
 */
export type TaskTarget =
  | { kind: "this"; threadId: string }
  | { kind: "new"; threadId: null; /** The repository is no project: the daemon clones it first ("Clones o/r first"). */ clones: string }
  | { kind: "other"; threadId: string; name: string }
  | { kind: "open"; threadId: string; name: string };

export interface TaskRouting {
  default: TaskTarget;
  /** The ▾ menu, the default first. */
  targets: TaskTarget[];
}

/** A thread's name as the menu shows it: its id when it has none or is not known. */
export type ThreadName = (id: string) => string;

/**
 * The daemon's place as a target, named by name. `here` says "this thread" of the thread that
 * asks; without it that thread goes by its name, as in the review menu.
 */
export function targetOf(p: WorkPlaceView, clones: string, name: ThreadName, here = true): TaskTarget {
  if (p.threadId === "") return { kind: "new", threadId: null, clones };
  if (p.opens) return { kind: "open", threadId: p.threadId, name: name(p.threadId) };
  if (p.asks && here) return { kind: "this", threadId: p.threadId };
  return { kind: "other", threadId: p.threadId, name: name(p.threadId) };
}

/** The daemon's route (pr.get's work) as the button's default and its menu (targetOf). */
export function routingOf(r: WorkRouteView, clones: string, name: ThreadName, here = true): TaskRouting {
  const targets = r.places.map((p) => targetOf(p, clones, name, here));
  const at = r.places.findIndex((p) => p.threadId === r.goes.threadId);
  return { default: targets[at] ?? targetOf(r.goes, clones, name, here), targets };
}

/** The button: "Fix in this thread", "Fix in new thread", "Fix in <name>". */
export function buttonLabel(verb: string, t: TaskTarget): string {
  switch (t.kind) {
    case "this":
      return `${verb} in this thread`;
    case "new":
      return `${verb} in new thread`;
    case "other":
      return `${verb} in ${t.name}`;
    case "open":
      return "Open thread";
  }
}

/** A menu item: "In this thread", "In a new thread", "In <name>". */
export function menuLabel(t: TaskTarget): string {
  switch (t.kind) {
    case "this":
      return "In this thread";
    case "new":
      return "In a new thread";
    case "other":
      return `In ${t.name}`;
    case "open":
      return "Open thread";
  }
}

/** A menu item's hint: the clone a new thread starts with, if any. */
export const menuHint = (t: TaskTarget): string => (t.kind === "new" && t.clones ? `Clones ${t.clones} first` : "");

/**
 * pr.task's args for the target: --thread for a thread, --new for a new one. Without a target the
 * daemon chooses, as pr.get's work says for the thread that asks: the button's default, so that a
 * thread that went since is not sent to.
 */
export function prTaskArgs(ref: PrRef, kind: TaskKind, t: TaskTarget | null): Record<string, string> {
  const args: Record<string, string> = { repo: ref.slug, number: String(ref.number), kind };
  if (t === null) return args;
  if (t.threadId === null) args.new = "true";
  else args.thread = t.threadId;
  return args;
}
