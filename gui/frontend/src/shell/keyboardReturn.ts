/**
 * Where the keyboard goes when a modal dialog closes; the dialog's frame (components/ui/dialog.tsx)
 * does this for every dialog. Radix's modal Dialog hands it to its Dialog.Trigger; a dialog opened
 * from a store, a chord or a command (Help, Settings, Remove space, a confirmation) has none, so the
 * keyboard fell to <body> and the pane's keys stopped working until a click. As it opens, a dialog
 * notes what had the keyboard and what stands for it once that is gone (noteWayBack); closing, it
 * hands the keyboard to the first of those still there (giveWayBack).
 */
import { keyboardAt } from "@/shell/keyboardAt";
import { useLayoutStore } from "@/stores/layout";
import { requestPaneFocus } from "@/stores/shellView";

const MODAL = '[role="dialog"], [role="alertdialog"]';
const OPEN_MODAL = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';
/** A dialog or menu on its way out: what is in it takes the keyboard no more. */
const GOING = '[role="dialog"][data-state="closed"], [role="alertdialog"][data-state="closed"], [role="menu"][data-state="closed"]';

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

/** A dialog's way back: what had the keyboard as it opened, then what stands for it once that is gone, in order. */
export interface WayBack {
  readonly to: readonly Element[];
  /** Handed back: a second close (the frame's, then Radix's) does nothing. */
  given: boolean;
}

/** The ways back of the dialogs that are open or closing, by their content: a dialog opened from inside one goes on along its way. */
const dialogs = new WeakMap<Element, WayBack>();

/**
 * The way back of a dialog that went this moment without handing the keyboard back. A dialog that
 * replaces it in the same commit (a request's dialog keyed by its request) finds the keyboard on
 * <body>, and takes this way on.
 */
let orphan: WayBack | null = null;

/**
 * What stands for `el` once it is gone. In a menu: its trigger, as Radix's menu hands the keyboard
 * back to it (a submenu's trigger is in the menu above, so on to that one's). In a dialog: that
 * dialog, which takes it while it stays open (a dialog over a dialog), then where it goes back to (a
 * pick in the palette, a dialog that opened the next one).
 */
function behind(el: Element, depth = 0): Element[] {
  if (depth > 8) return [];
  const menu = el.closest('[role="menu"][aria-labelledby]');
  if (menu) {
    const trigger = document.getElementById(menu.getAttribute("aria-labelledby") ?? "");
    return trigger && !menu.contains(trigger) ? [trigger, ...behind(trigger, depth + 1)] : [];
  }
  const dialog = el.closest(MODAL);
  if (dialog) return [dialog, ...(dialogs.get(dialog)?.to ?? [])];
  return [];
}

/** As the dialog whose content is `content` opens (before it takes the keyboard): its way back. */
export function noteWayBack(content: Element): WayBack {
  const at = keyboardAt();
  const none = at === null || at === document.body;
  const way = none && orphan ? orphan : { to: none ? [] : [at, ...behind(at)], given: false };
  orphan = null;
  dialogs.set(content, way);
  return way;
}

/** The dialog went (unmounted) with `way` not handed back: one that replaces it this moment takes it on. */
export function leaveWayBack(way: WayBack): void {
  if (way.given) return;
  orphan = way;
  queueMicrotask(() => {
    if (orphan === way) orphan = null;
  });
}

/**
 * Hands the keyboard back along `way`: to the first that is still there and takes it, else into
 * the focused pane. Leaves it alone when it has already moved somewhere real (a command the dialog
 * ran focused something), and while another modal is open hands it back only into that one (Help
 * closed by opening Settings keeps Settings' keyboard; Help opened over Settings returns into
 * Settings). `closing` is the dialog's content: the keyboard still in it is in no real place.
 */
export function giveWayBack(way: WayBack, closing: Element | null): void {
  if (way.given) return;
  const active = document.activeElement;
  if (active !== null && active !== document.body && !(closing?.contains(active) ?? false)) return;
  const other = otherOpenModal(closing);
  for (const to of way.to) {
    if (!(to instanceof HTMLElement) || to === document.body || !to.isConnected || to.closest(GOING) || to.closest("[inert]")) continue;
    if (other !== null && !other.contains(to)) continue;
    to.focus({ preventScroll: true });
    if (document.activeElement === to) {
      way.given = true;
      return;
    }
    // A pane's body takes the keyboard only while it has it: its pane puts the keyboard back into its tab.
    const pane = to.closest<HTMLElement>('[data-testid="shell-pane"]')?.dataset.paneId;
    if (pane) {
      requestPaneFocus(pane);
      way.given = true;
      return;
    }
  }
  if (other !== null) return;
  keyboardIntoFocusedPane();
  way.given = true;
}

/**
 * The Dialog.Trigger of the open dialog whose content is `content`, which Radix hands the keyboard
 * back to; null when it has none. Radix names the content in its trigger's aria-controls only while
 * the dialog is open, so this is read as it opens.
 */
export function triggerOf(content: Element): Element | null {
  const id = content.id;
  if (id === "") return null;
  for (const el of document.querySelectorAll("[aria-controls]")) if (el.getAttribute("aria-controls") === id) return el;
  return null;
}
