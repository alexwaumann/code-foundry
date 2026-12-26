/**
 * The keyboard for a plugin's page when the user goes to its tab. The page is in a web view of its
 * own (components/page/NativePage.tsx), which no focus in the shell reaches, so where the shell
 * would move the keyboard into a tab (a focus request it serves: a tab opened, a pane or tab
 * moved to by a key, the palette, a tab closed; or a click on the tab in the strip), it also asks
 * the tab's page to take it. The page takes it once it is drawn, unless the user moved the
 * keyboard since (lib/focusMoves.ts): what the ask's own press did to the focus does not count.
 *
 * Nothing asks when a thread, the CLI or a page opens a tab without the user's focus: the window
 * then serves no request, and a strip was not clicked.
 */
import { keyboardMark, keyboardMovedSince } from "@/lib/focusMoves";

let asked = { tabId: "", seq: 0, mark: 0 };
let served = 0;
const listeners = new Set<() => void>();

/** The user went to this tab: the page it shows takes the keyboard, now or once it is drawn. */
export function askPageKeyboard(tabId: string): void {
  asked = { tabId, seq: asked.seq + 1, mark: keyboardMark() };
  for (const listener of listeners) listener();
}

/**
 * Whether the page of this tab is to take the keyboard now, marking the ask served: it was asked
 * for this tab, not yet served, and the user has not moved the keyboard since.
 */
export function takePageKeyboard(tabId: string): boolean {
  if (tabId === "" || asked.tabId !== tabId || asked.seq <= served || keyboardMovedSince(asked.mark)) return false;
  served = asked.seq;
  return true;
}

/** Calls `listener` after each ask. Returns the unsubscribe. */
export function onPageKeyboardAsk(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Back to the start (tests). */
export function resetPageKeyboard(): void {
  asked = { tabId: "", seq: 0, mark: 0 };
  served = 0;
}
