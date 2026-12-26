/**
 * The routings of a readiness box's task buttons (taskRouting, and reviewRouting for the
 * review-request rows): the daemon's answer for the thread that asks (pr.get's work), with the
 * threads it names by their names now.
 */
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { PrWorkView } from "@/api/prWork";
import { usePrWork } from "@/stores/prWork";
import { useThreadsStore } from "@/stores/threads";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { reviewRoutingOf, type ReviewRouting } from "./reviewRouting";
import { routingOf, type TaskRouting } from "./taskRouting";

/** A readiness box's routings: every task kind's but review's (tasks), and the review rows' (review). */
export interface RowRouting {
  tasks: TaskRouting;
  review: ReviewRouting;
}

/** The threads that w names, each once. */
export function workThreads(w: PrWorkView | null): string[] {
  if (!w) return [];
  const ids = [...w.fix.places, ...w.review.places].map((p) => p.threadId);
  if (w.reviewed) ids.push(w.reviewed.threadId);
  return [...new Set(ids.filter(Boolean))];
}

/** The routings for w, threads named by names (the id when unnamed or unknown). */
export function rowRouting(w: PrWorkView, names: Readonly<Record<string, string>>): RowRouting {
  const name = (id: string) => names[id]?.trim() || id;
  return { tasks: routingOf(w.fix, w.clones, name), review: reviewRoutingOf(w, name) };
}

/**
 * The routings of ref's task buttons for the thread that asks: the selected one in the window, a
 * page's own in its dialog. Null until the daemon has answered for ref, or with `exact` for thread
 * (usePrWork).
 */
export function useTaskRouting(ref: PrRef, thread: string | null, exact = false): RowRouting | null {
  const work = usePrWork(ref, thread, exact);
  const ids = useMemo(() => workThreads(work), [work]);
  const names = useThreadsStore(useShallow((s) => ids.map((id) => s.byId[id]?.name ?? "")));
  return useMemo(() => (work ? rowRouting(work, Object.fromEntries(ids.map((id, i) => [id, names[i] ?? ""]))) : null), [work, ids, names]);
}
