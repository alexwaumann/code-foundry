/**
 * Where the review-request task goes (the "Your review is requested" and "Changed since
 * your review" rows), as pure data. Every other task kind keeps taskRouting.
 *
 * A review thread for the pull request is one of the user's own threads (TaskThread.user),
 * not archived (a snoozed one counts), whose link to it has the review role (pr.task
 * review-request made it, #1055). It is on this head when its recorded head equals the pull
 * request's, both known, case aside. Three states:
 *
 * - none: no review thread. "Review in new thread"; the menu is New thread, then the user's
 *   unarchived threads that link the pull request (any role) by most recent activity. The
 *   default stays New thread even when the selected thread links it: a review is its own
 *   thread unless the user picks one.
 * - changed: review threads, none on this head. "Re-review in same thread" sends into the
 *   most recently handed one (the daemon scopes it to what changed); the menu is the review
 *   threads, most recent review first, then New thread.
 * - current: a review thread is on this head. "Open thread" opens it; the menu is Open
 *   thread, then New thread.
 *
 * An unknown pull request head (a detail without one) never claims a change: a review
 * thread then counts as current.
 */
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { buttonLabel, menuHint, menuLabel, TASK_TITLES, threadName, type TaskRouting, type TaskTarget, type TaskThread } from "./taskRouting";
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

const sameSha = (a: string, b: string): boolean => a !== "" && b !== "" && a.toLowerCase() === b.toLowerCase();

const byActivity = (a: TaskThread, b: TaskThread): number => b.activity - a.activity || a.id.localeCompare(b.id);
const byReview = (a: TaskThread, b: TaskThread): number => b.reviewedAt - a.reviewedAt || byActivity(a, b);

/** Whether t is a review thread for the pull request (see the file comment). */
export const isReviewThread = (t: TaskThread): boolean => t.user && t.links && !t.archived && t.role === "review";

/**
 * The review-request routing for ref. `headSha` is the pull request's head ("" when not
 * known); `threads` the threads that may be targets (those that link ref; others are
 * ignored); `isProject` whether a project is a clone of the repository.
 */
export function reviewRouting(input: { ref: PrRef; headSha: string; threads: readonly TaskThread[]; isProject: boolean }): ReviewRouting {
  const { ref, headSha, threads, isProject } = input;
  const fresh: TaskTarget = { kind: "new", threadId: null, clones: isProject ? "" : ref.slug };
  const reviews = threads.filter(isReviewThread).sort(byReview);
  const named = (t: TaskThread): ReviewThread => ({ id: t.id, name: threadName(t), headSha: t.reviewHeadSha });
  const onHead = headSha === "" ? reviews[0] : reviews.find((t) => sameSha(t.reviewHeadSha, headSha));
  if (onHead) {
    const open: TaskTarget = { kind: "open", threadId: onHead.id, name: threadName(onHead) };
    return { state: "current", thread: named(onHead), default: open, targets: [open, fresh] };
  }
  const [latest] = reviews;
  if (latest) {
    const targets: TaskTarget[] = reviews.map((t) => ({ kind: "other", threadId: t.id, name: threadName(t) }));
    return { state: "changed", thread: named(latest), default: targets[0] ?? fresh, targets: [...targets, fresh] };
  }
  const linking: TaskTarget[] = threads
    .filter((t) => t.user && t.links && !t.archived)
    .sort(byActivity)
    .map((t) => ({ kind: "other", threadId: t.id, name: threadName(t) }));
  return { state: "none", thread: null, default: fresh, targets: [fresh, ...linking] };
}

/** What a task button shows: its words, the menu's heading, and each menu item (the default first). */
export interface TaskMenu {
  label: string;
  title: string;
  items: { target: TaskTarget; text: string; hint: string }[];
  default: TaskTarget;
}

/** Every kind but review-request: "Fix in this thread", items "In <name>". */
export function taskMenu(kind: TaskKind, verb: string, r: TaskRouting): TaskMenu {
  return { label: buttonLabel(verb, r.default), title: TASK_TITLES[kind], default: r.default, items: r.targets.map((t) => ({ target: t, text: menuLabel(t), hint: menuHint(t) })) };
}

const REVIEW_LABELS: Readonly<Record<ReviewState, string>> = {
  none: "Review in new thread",
  changed: "Re-review in same thread",
  current: "Open thread",
};

/** The review-request button: the state's words; items "New thread", "Open thread", or a thread's name. */
export function reviewMenu(r: ReviewRouting): TaskMenu {
  const text = (t: TaskTarget): string => (t.kind === "new" ? "New thread" : t.kind === "open" ? "Open thread" : t.kind === "other" ? t.name : "This thread");
  return {
    label: REVIEW_LABELS[r.state],
    title: r.state === "changed" ? "Review what changed (read-only, nothing is submitted)" : TASK_TITLES["review-request"],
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
