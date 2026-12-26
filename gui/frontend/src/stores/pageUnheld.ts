import { create } from "zustand";
import { requestConfirm } from "./confirm";

/**
 * The tabs whose page has text typed in it that Code Foundry does not hold (pagelib's
 * useUnsavedText while another tab's text of the file is newer, or a hand-in failed), by layout
 * tab id: the tab keeps its page loaded, has the dot of unsaved work, and asks before it closes,
 * so that what the user typed is never lost without a question. A mark only: the text stays in
 * the page.
 */
const usePageUnheld = create<ReadonlySet<string>>(() => new Set());

/** The page in `tabId` holds such text until the returned function is called. */
export function markUnheld(tabId: string): () => void {
  usePageUnheld.setState(new Set(usePageUnheld.getState()).add(tabId), true);
  return () => {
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
