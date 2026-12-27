import type { EmberBoardView, EmberTaskView } from "@/ember/api/ember";
import type { ThreadView } from "@/api/threads";
import { workingThreads } from "./ember";
import { statusLine } from "@/lib/statusLine";

const gestures = ["burst", "twirl", "heart"] as const;
export type Celebration = (typeof gestures)[number];

export function isCelebration(motion: string | null): motion is Celebration {
  return gestures.some((gesture) => gesture === motion);
}

/** Draw all three before refilling. Don't repeat across the seam either. */
export function celebrationBag() {
  let remaining: Celebration[] = [];
  let last: Celebration | undefined;
  return (): Celebration => {
    if (remaining.length === 0) remaining = [...gestures];
    const choices = remaining.filter((g) => g !== last);
    const next = choices[Math.floor(Math.random() * choices.length)] ?? gestures[0];
    remaining.splice(remaining.indexOf(next), 1);
    last = next;
    return next;
  };
}

const open = (task: EmberTaskView) => task.state !== "done" && task.state !== "cancelled";

/** One observer per live board stream. A task can close before its worker stops or
 * before Ember finishes its reply. Either stream may deliver the final change. */
export function watchFinish() {
  let previous: EmberBoardView | null = null;
  let pending = false;
  return (board: EmberBoardView | null, resident: ThreadView | undefined): boolean => {
    const before = previous;
    previous = board;
    if (before === board && !pending) return false;
    if (
      !before?.status.enabled ||
      !board?.status.enabled ||
      !board.status.threadId ||
      before.status.threadId !== board.status.threadId ||
      before.resetId !== board.resetId ||
      before.status.epoch !== board.status.epoch ||
      board.followUps?.some((f) => f.state === "needs" || f.state === "missed" || f.state === "running") ||
      board.tasks.some(open)
    ) {
      pending = false;
      return false;
    }
    if (before !== board && before.tasks.some(open)) {
      const done = new Set(board.tasks.filter((t) => t.state === "done").map((t) => t.id));
      pending = before.tasks.every((t) => !open(t) || done.has(t.id));
    }
    if (!pending || workingThreads(board.tasks) > 0) return false;
    const kind = statusLine(resident).kind;
    if (kind === "working" || kind === "waiting") return false;
    pending = false;
    return !!resident && (kind === "place" || kind === "finished");
  };
}
