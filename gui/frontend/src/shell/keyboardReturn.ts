/**
 * Where the keyboard goes when a modal dialog closes. Radix's modal Dialog hands it to its
 * Dialog.Trigger; a dialog opened from a store (Help on cmd+/, Remove space, Merge) has none, so
 * the keyboard fell to <body> and the pane's keys stopped working until a click. These hand it
 * back to what had it when the dialog opened, else into the current space's focused pane.
 * See docs/notes/keyboard-focus-fuzz.md.
 */
import { useCallback, useRef } from "react";
import { useLayoutStore } from "@/stores/layout";
import { requestPaneFocus } from "@/stores/shellView";

const OPEN_MODAL = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

/** The keyboard goes into the current space's focused pane. */
export function keyboardIntoFocusedPane(): void {
  const s = useLayoutStore.getState();
  const pane = s.spaces[s.currentSpaceId]?.focus ?? "";
  if (pane) requestPaneFocus(pane);
}

/** An open modal other than `closing` (and not inside it); null when there is none. */
function otherOpenModal(closing: Element | null): Element | null {
  for (const m of document.querySelectorAll(OPEN_MODAL)) {
    if (closing === null || (m !== closing && !closing.contains(m))) return m;
  }
  return null;
}

/**
 * A dialog's onCloseAutoFocus: the keyboard back to `to` (what had it when the dialog opened, or
 * the button that opened it), else into the focused pane. Leaves it alone when it has already
 * moved somewhere real (a command the dialog ran focused something), or when another modal is open
 * and `to` is not inside it (Help closed by opening Settings keeps Settings' keyboard; Help opened
 * over Settings returns into Settings). `closing` is the dialog's content, by default the event's.
 */
export function returnKeyboard(e: Event, to: Element | null, closing: Element | null = e.currentTarget instanceof Element ? e.currentTarget : null): void {
  if (e.defaultPrevented) return;
  e.preventDefault();
  const active = document.activeElement;
  if (active !== null && active !== document.body && !(closing?.contains(active) ?? false)) return;
  const other = otherOpenModal(closing);
  if (other !== null && (to === null || !other.contains(to))) return;
  if (to instanceof HTMLElement && to !== document.body && to.isConnected) {
    to.focus({ preventScroll: true });
    if (document.activeElement === to) return;
  }
  if (other === null) keyboardIntoFocusedPane();
}

/**
 * For a dialog opened from a store: `remember` in its onOpenAutoFocus (Radix fires it before it
 * moves the keyboard in) keeps what had the keyboard; `onCloseAutoFocus` returns it there. A
 * second open while it shows (Help switching tabs) keeps the first.
 */
export function useKeyboardReturn(): { remember: () => void; onCloseAutoFocus: (e: Event) => void } {
  const opener = useRef<Element | null>(null);
  const held = useRef(false);
  const remember = useCallback(() => {
    if (held.current) return;
    held.current = true;
    opener.current = document.activeElement;
  }, []);
  const onCloseAutoFocus = useCallback((e: Event) => {
    const to = opener.current;
    held.current = false;
    opener.current = null;
    returnKeyboard(e, to);
  }, []);
  return { remember, onCloseAutoFocus };
}
