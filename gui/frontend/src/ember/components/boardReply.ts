import type { EmberBoardView, EmberTaskView } from "@/ember/api/ember";
import type { CitationBody } from "@/lib/citation";
import { workQuote } from "@/ember/lib/emberReply";
import { getTimeline } from "@/stores/cite";
import { emberThreadOf, useEmberStore } from "@/ember/stores/ember";
import { openEmber } from "@/ember/stores/emberPanel";
import { useThreadsStore } from "@/stores/threads";
import { replyWith } from "./replyWith";

/** The message a task's quote comes from: the user's request that links it (or its parent); "" when none does. */
export function taskSource(board: EmberBoardView | null, task: Pick<EmberTaskView, "id" | "parentId">): string {
  const ids = [task.id, task.parentId].filter(Boolean);
  return board?.requests?.find((r) => r.taskIds.some((id) => ids.includes(id)))?.itemId ?? "";
}

/** A Reply from the Board that waits for Ember's chat to open (one at a time; the latest wins). */
let waiting: { threadId: string; body: CitationBody; at: number } | null = null;

/** How long a Reply waits for the chat: it opens at once, and a chat opened later must not take a quote nobody remembers. */
const WAIT_MS = 10_000;

/**
 * Reply on a Board card: the task as a quote chip in Ember's composer, the same chip a result
 * card's Reply makes, and the keyboard there. When Ember's chat is not on screen it opens
 * first, and the chip goes in once its composer is there (BoardReplyLanding).
 */
export function replyFromBoard(task: Pick<EmberTaskView, "id" | "parentId" | "title">): void {
  const threadId = emberThreadOf(useThreadsStore.getState());
  if (!threadId) return;
  const body = workQuote(threadId, taskSource(useEmberStore.getState().board, task), { kind: "task", id: task.id, title: task.title });
  if (getTimeline(threadId)) {
    replyWith(threadId, body);
    return;
  }
  waiting = { threadId, body, at: performance.now() };
  openEmber(threadId);
}

/** The Reply waiting for this chat's composer, taken (BoardReplyLanding, after the composer mounted). */
export function takeBoardReply(threadId: string): CitationBody | null {
  if (waiting?.threadId !== threadId) return null;
  const { body, at } = waiting;
  waiting = null;
  return performance.now() - at < WAIT_MS ? body : null;
}

/** Test seam: forget a Reply left waiting. */
export function resetBoardReply(): void {
  waiting = null;
}
