import { create } from "zustand";
import { requestConfirm } from "./confirm";

/**
 * The tabs whose page has text typed in it that Code Foundry does not hold (pagelib's
 * useUnsavedText from a keystroke until its hand-in is answered, while another tab's is newer, or
 * when a hand-in failed), by layout tab id: the tab keeps its page loaded, has the dot of unsaved
 * work, and asks before it closes, so that what the user typed is never lost without a question.
 * A mark only: the text stays in the page.
 */
const usePageUnheld = create<ReadonlySet<string>>(() => new Set());

/** How each marked page hands its text in when asked: whether Code Foundry, and the window, have it all then. */
const handIns = new Map<string, () => Promise<boolean>>();

/**
 * How long a close waits for the pages it would drop to hand in what is typed in them, before it
 * asks about text that only they have.
 */
export const HAND_IN_WAIT_MS = 1000;

/** The page in `tabId` holds such text until the returned function is called; `handIn` asks it to hand the text in now. */
export function markUnheld(tabId: string, handIn?: () => Promise<boolean>): () => void {
  usePageUnheld.setState(new Set(usePageUnheld.getState()).add(tabId), true);
  if (handIn) handIns.set(tabId, handIn);
  return () => {
    if (handIns.get(tabId) === handIn) handIns.delete(tabId);
    const next = new Set(usePageUnheld.getState());
    next.delete(tabId);
    usePageUnheld.setState(next, true);
  };
}

export function useUnheld(tabId: string): boolean {
  return usePageUnheld((s) => s.has(tabId));
}

export function isUnheld(tabId: string): boolean {
  return usePageUnheld.getState().has(tabId);
}

/** Whether any tab's page holds such text. */
export function anyUnheld(): boolean {
  return usePageUnheld.getState().size > 0;
}

/** Calls `fn` whenever a tab is marked or let go. Returns its removal. */
export function onUnheldChange(fn: () => void): () => void {
  return usePageUnheld.subscribe(fn);
}

/**
 * Before a question about such text: has the pages of these tabs hand it in now, and waits for
 * them up to HAND_IN_WAIT_MS, so that a close a moment after typing asks about text Code Foundry
 * holds, with Save. The tabs among them whose text is still only in their page, which are asked
 * about as such: a page that did not answer in time or could not hand it in, or that is behind
 * another tab's newer text.
 */
export function handInFirst(tabIds: readonly string[]): Promise<ReadonlySet<string>> {
  const asked = tabIds.filter(isUnheld);
  if (asked.length === 0) return Promise.resolve(new Set());
  const held = new Set<string>();
  const all = Promise.all(asked.map(async (id) => {
    const handIn = handIns.get(id);
    if (handIn && (await handIn().catch(() => false))) held.add(id);
  }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((done) => { timer = setTimeout(done, HAND_IN_WAIT_MS); });
  return Promise.race([all, late]).then(() => {
    clearTimeout(timer);
    return new Set(asked.filter((id) => !held.has(id)));
  });
}

/** Asked before a tab with such text closes: true to let the text go. */
export function confirmDropUnheld(name: string): Promise<boolean> {
  return requestConfirm({
    title: `Discard the edits in ${name || "this tab"}?`,
    message: "Code Foundry does not hold them, as another tab's edits of the file are newer or they could not be handed in. They are lost if you discard them.",
    confirmLabel: "Discard",
    cancelLabel: "Keep editing",
    initialFocus: "cancel",
    centered: true,
  });
}
