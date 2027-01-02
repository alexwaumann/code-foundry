/**
 * The keyboard follows a focus that a call from outside the window moved: the user's CLI, a
 * --focus, a page just after a click in it. The daemon says which commits those are
 * (LayoutEvent.keyboard_tab, the tab the focus went to); a focus that moved by itself (a tab or
 * pane closed, an open without focus, the daemon placing a new thread, a restore at start, another
 * window's own) names none, and the keyboard stays where it is. Without this the layout, the
 * selection and the palette's context moved to the new tab while the keyboard stayed in the old
 * one (a page's frame, a composer), and the next key or command acted there.
 *
 * Only a delta that the layout applies as it arrives moves it: never a snapshot (a reconnect, a
 * resync), nor a delta replayed after a resync. It moves nothing when the tab is no longer the
 * current space's focused one by then (the user, or a later commit, went elsewhere), nor while the
 * keyboard is where moving it would lose what the user is doing: a composition in an input
 * method, the palette, a dialog (the app's or a page's), the sidebar. What serves the request
 * later (a tab still drawing, a prompt that mounts, a page that loads) serves it only while the
 * user has pressed nothing since (stores/shellView.ts focusRequest.outside). It moves focus inside
 * the window only: a window behind another app stays behind.
 */
import type { LayoutEventView } from "@/api/layout";
import { keyboardMark } from "@/lib/focusMoves";
import { topModal } from "@/lib/modalFocus";
import { useLayoutStore } from "@/stores/layout";
import { usePageDialogsStore } from "@/stores/pageDialogs";
import { requestPaneFocusFromOutside } from "@/stores/shellView";
import { useUiStore } from "@/stores/ui";

let composing = false;

// Capture on the window: a composition in any of the shell's fields. One in a page's own web view
// or frame is the page's, which holds the keyboard anyway.
if (typeof window !== "undefined") {
  window.addEventListener("compositionstart", () => (composing = true), true);
  window.addEventListener("compositionend", () => (composing = false), true);
}

/** Why the keyboard stays where it is now, or null when it may follow. */
export function keyboardHeld(): string | null {
  if (composing) return "composing";
  const ui = useUiStore.getState();
  if (ui.palette.open) return "palette";
  if (ui.renamingThreadId !== null) return "rename";
  if (topModal() !== null) return "dialog";
  if (usePageDialogsStore.getState().list.length > 0) return "page dialog";
  const at = document.activeElement;
  if (at?.closest('[data-testid="sidebar"], [data-testid="sidebar-rail"]')) return "sidebar";
  return null;
}

/**
 * After a delta the layout applied as it arrived (stores/layout.ts): the keyboard goes into the
 * tab it names when that is still the current space's focused pane's active tab.
 */
export function followKeyboard(ev: Extract<LayoutEventView, { kind: "delta" }>): void {
  const tab = ev.keyboardTab;
  if (tab === "") return;
  const s = useLayoutStore.getState();
  const pane = s.spaces[s.currentSpaceId]?.focus ?? "";
  if (pane === "" || s.panes[pane]?.active !== tab) return;
  if (keyboardHeld() !== null) return;
  requestPaneFocusFromOutside(pane, keyboardMark());
}

/** Tests: no composition going on. */
export function resetKeyboardFollows(): void {
  composing = false;
}
