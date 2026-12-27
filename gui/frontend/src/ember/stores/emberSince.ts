import { create } from "zustand";
import type { SinceLine } from "@/ember/lib/emberSince";

/**
 * The "New since" line of this visit to Ember's chat (ember/components/EmberVisit): after
 * which item the new part starts, and what the line says. Set when the chat opens with
 * something new; gone when the user sends a message or leaves.
 */
export interface EmberSince extends SinceLine {
  /** The last turn's end the user had seen ("" when none: everything is new). */
  after: string;
}

interface EmberSinceState {
  /** null: the user sent a message this visit, so the line stays gone until they leave. */
  byThread: Readonly<Record<string, EmberSince | null>>;
}

const useEmberSinceStore = create<EmberSinceState>(() => ({ byThread: {} }));

function put(threadId: string, since: EmberSince | null | undefined): void {
  useEmberSinceStore.setState((s) => {
    if (s.byThread[threadId] === since) return s;
    const { [threadId]: _old, ...byThread } = s.byThread;
    return { byThread: since === undefined ? byThread : { ...byThread, [threadId]: since } };
  });
}

/** The line of this visit (again, when the interruptions setting changes it); not after a send. */
export function setEmberSince(threadId: string, since: EmberSince): void {
  if (useEmberSinceStore.getState().byThread[threadId] !== null) put(threadId, since);
}

/** Nothing new to mark (the setting now leaves nothing out of the summary). */
export function clearEmberSince(threadId: string): void {
  if (useEmberSinceStore.getState().byThread[threadId] !== null) put(threadId, undefined);
}

/** The user wrote: the line has done its job for the rest of the visit. */
export function dismissEmberSince(threadId: string): void {
  put(threadId, null);
}

/** The user left: the next visit starts afresh. */
export function endEmberSince(threadId: string): void {
  put(threadId, undefined);
}

export function useEmberSince(threadId: string): EmberSince | undefined {
  return useEmberSinceStore((s) => s.byThread[threadId] ?? undefined);
}
