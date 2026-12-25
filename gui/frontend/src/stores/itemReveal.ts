/**
 * thread.open --item in this window (UiIntent.ShowThreadItem): a thread's conversation
 * scrolled to one of its items, its row at the top, as the prompt rail's jump does. The
 * request waits, per thread, until the thread shows in a pane that is not in the background
 * and its log has the item; a later one for the thread replaces it. Memory only: it is about
 * what the window shows now.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { getTimeline, type TimelineHandle } from "./cite";
import { useThreadStore } from "./thread";

interface ItemRevealState {
  /** The item each thread waits to show, by thread id. */
  byThread: Readonly<Record<string, string>>;
}

export const useItemRevealStore = create<ItemRevealState>(() => ({ byThread: {} }));

/** Asks for a thread's item to be shown (the intent's handler). */
export function showThreadItem(threadId: string, itemId: string): void {
  useItemRevealStore.setState((s) => ({ byThread: { ...s.byThread, [threadId]: itemId } }));
}

/** Done with a thread's request, unless a newer one came meanwhile. */
function settle(threadId: string, itemId: string): void {
  useItemRevealStore.setState((s) => {
    if (s.byThread[threadId] !== itemId) return s;
    return { byThread: Object.fromEntries(Object.entries(s.byThread).filter(([id]) => id !== threadId)) };
  });
}

/** How many frames a reveal waits for the thread's timeline and the item's row (the list mounting, a fold opening). */
const REVEAL_FRAMES = 60;

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
}

/** The key of the row that shows the item (TimelineHandle.rowOf), else of the row keyed by its id. */
function rowKey(tl: TimelineHandle, itemId: string): string | undefined {
  if (tl.rowOf) return tl.rowOf(itemId);
  return tl.rowKeys().includes(itemId) ? itemId : undefined;
}

/**
 * Scrolls the thread's timeline to the row that shows the item, its top at the list's top,
 * opening the turn whose fold hides it first. From the next frame: a list just mounted has
 * placed itself by then, and an effect run that was undone before it (`alive` false) does
 * nothing. False when no row shows it within REVEAL_FRAMES, or when `alive` turns false.
 */
export async function revealItem(threadId: string, itemId: string, alive: () => boolean = () => true): Promise<boolean> {
  let opened = false;
  for (let i = 0; i < REVEAL_FRAMES; i++) {
    await nextFrame();
    if (!alive()) return false;
    const tl = getTimeline(threadId);
    const key = tl ? rowKey(tl, itemId) : undefined;
    if (tl && key !== undefined) return tl.showRow(key, "start");
    if (tl && !opened) opened = tl.unfold?.(itemId) ?? false;
  }
  return false;
}

/**
 * A thread pane's part (ThreadPane): shows the item the thread waits to show once the pane
 * is on screen and the log has the item, then forgets the request. `onScreen` is false for a
 * tab in its pane's background.
 */
export function useItemReveal(threadId: string, onScreen: boolean): void {
  const itemId = useItemRevealStore((s) => s.byThread[threadId]);
  const has = useThreadStore((s) => itemId !== undefined && s.logs[threadId]?.byId[itemId] !== undefined);
  useEffect(() => {
    if (itemId === undefined || !has || !onScreen) return;
    let alive = true;
    void revealItem(threadId, itemId, () => alive).then(() => {
      if (alive) settle(threadId, itemId);
    });
    return () => {
      alive = false;
    };
  }, [threadId, itemId, has, onScreen]);
}
