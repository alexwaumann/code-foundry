/**
 * Where the review task goes (the "Your review is requested" and "Changed since your review"
 * rows), as the daemon says it (pr.get's work, internal/command/prwork.go). Every other task kind
 * goes by the fix route (taskRouting.ts). Three states:
 *
 * - none: no review thread. "Review in new thread"; the menu is New thread, then the user's
 *   threads that link the pull request.
 * - changed: review threads, none on this head. "Re-review in same thread" sends into the one
 *   handed a review most recently (the daemon scopes it to what changed); the menu is the review
 *   threads, then New thread.
 * - current: a review thread is on this head. "Open thread" opens it; the menu is Open thread,
 *   then New thread.
 */
import type { PrWorkView } from "@/api/prWork";
import { buttonLabel, menuHint, menuLabel, routingOf, TASK_TITLES, type TaskRouting, type TaskTarget, type ThreadName } from "./taskRouting";
import type { TaskKind } from "./readiness";

export type ReviewState = "none" | "changed" | "current";

/** The thread a review row names: the most recent review (the most recent on this head when current). */
export interface ReviewThread {
  id: string;
  name: string;
  /** The head it was handed; "" when the daemon did not know it. */
  headSha: string;
}

export interface ReviewRouting extends TaskRouting {
  state: ReviewState;
  /** Null exactly when state is none. */
  thread: ReviewThread | null;
}

/** The review routing of the daemon's work, every thread by its name (name). */
export function reviewRoutingOf(w: PrWorkView, name: ThreadName): ReviewRouting {
  const r = w.reviewed;
  const thread: ReviewThread | null = r ? { id: r.threadId, name: name(r.threadId), headSha: r.head } : null;
  const state: ReviewState = r === null ? "none" : r.current ? "current" : "changed";
  return { state, thread, ...routingOf(w.review, w.clones, name, false) };
}

/** What a task button shows: its words, the menu's heading, and each menu item (the default first). */
export interface TaskMenu {
  label: string;
  title: string;
  items: { target: TaskTarget; text: string; hint: string }[];
  default: TaskTarget;
}

/** Every kind but review: "Fix in this thread", items "In <name>". */
export function taskMenu(kind: TaskKind, verb: string, r: TaskRouting): TaskMenu {
  return { label: buttonLabel(verb, r.default), title: TASK_TITLES[kind], default: r.default, items: r.targets.map((t) => ({ target: t, text: menuLabel(t), hint: menuHint(t) })) };
}

const REVIEW_LABELS: Readonly<Record<ReviewState, string>> = {
  none: "Review in new thread",
  changed: "Re-review in same thread",
  current: "Open thread",
};

/** The review button: the state's words; items "New thread", "Open thread", or a thread's name. */
export function reviewMenu(r: ReviewRouting): TaskMenu {
  const text = (t: TaskTarget): string => (t.kind === "new" ? "New thread" : t.kind === "open" ? "Open thread" : t.kind === "other" ? t.name : "This thread");
  return {
    label: REVIEW_LABELS[r.state],
    title: r.state === "changed" ? "Review what changed (read-only, nothing is submitted)" : TASK_TITLES.review,
    default: r.default,
    items: r.targets.map((t) => ({ target: t, text: text(t), hint: menuHint(t) })),
  };
}

/**
 * The row's line naming the review thread, around its name: "Changed since <name>
 * reviewed a3f9c21", "<name> reviewed an earlier version" (the recorded head unknown),
 * "<name> is reviewing a3f9c21" while it runs, "<name> reviewed a3f9c21" after. Null in
 * state none (the row keeps its own line).
 */
export function reviewLine(r: Pick<ReviewRouting, "state" | "thread">, headSha: string, running: boolean): { lead: string; tail: string } | null {
  const t = r.thread;
  if (t === null || r.state === "none") return null;
  const short = (sha: string) => sha.slice(0, 7);
  if (r.state === "changed") return t.headSha === "" ? { lead: "", tail: "reviewed an earlier version" } : { lead: "Changed since", tail: `reviewed ${short(t.headSha)}` };
  const sha = short(headSha || t.headSha);
  const verb = running ? "is reviewing" : "reviewed";
  return { lead: "", tail: sha ? `${verb} ${sha}` : `${verb} it` };
}
