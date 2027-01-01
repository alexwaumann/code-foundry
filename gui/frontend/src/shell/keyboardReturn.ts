/**
 * Where the keyboard goes when a modal dialog closes; the dialog's frame (components/ui/dialog.tsx)
 * does this for every dialog. Radix's modal Dialog hands it to its Dialog.Trigger; a dialog opened
 * from a store, a chord or a command (Help, Settings, Remove space, a confirmation) has none, so the
 * keyboard fell to <body> and the pane's keys stopped working until a click. As it opens, a dialog
 * notes what had the keyboard and what stands for it once that is gone (noteWayBack); closing, it
 * hands the keyboard to the first of those still there (giveWayBack), with a ring only for one who
 * came by keyboard. A menu that took its close over hands it back first (shell/menuReturn.ts), so
 * that the dialog its pick opens notes where the user was.
 */
import { lastInputWasKeyboard } from "@/lib/inputModality";
import { keyboardAt, keyboardFrom } from "@/shell/keyboardAt";
import { hand, menuTrigger, takes } from "@/shell/menuReturn";
import { useLayoutStore } from "@/stores/layout";
import { requestPaneFocus } from "@/stores/shellView";

const MODAL = '[role="dialog"], [role="alertdialog"]';
const OPEN_MODAL = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

/** The keyboard goes into the current space's focused pane; in a space with none, into the composer it draws as one (EmptySpace). */
export function keyboardIntoFocusedPane(): void {
  const s = useLayoutStore.getState();
  requestPaneFocus(s.spaces[s.currentSpaceId]?.focus ?? "");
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
  /** The user came by keyboard: where it goes back shows a ring. */
  readonly keyboard: boolean;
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
  if (el.closest('[role="menu"][aria-labelledby]')) {
    const trigger = menuTrigger(el);
    return trigger ? [trigger, ...behind(trigger, depth + 1)] : [];
  }
  const dialog = el.closest(MODAL);
  if (dialog) return [dialog, ...(dialogs.get(dialog)?.to ?? [])];
  return [];
}

/**
 * As the dialog whose content is `content` opens (before it takes the keyboard): its way back.
 * `from`: what had the keyboard before a field in the dialog took it as it mounted (the focus
 * event's relatedTarget), which Radix then gives no onOpenAutoFocus.
 */
export function noteWayBack(content: Element, from?: Element | null): WayBack {
  const at = from === undefined ? keyboardAt() : keyboardFrom(from);
  const none = at === null || at === document.body;
  const way = none && orphan ? orphan : { to: none ? [] : [at, ...behind(at)], keyboard: lastInputWasKeyboard(), given: false };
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
 * the modal below, else into the focused pane: never to nothing. Leaves it alone when it has already moved somewhere real (a command the dialog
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
    if (other !== null && !other.contains(to)) continue;
    if (hand(to, way.keyboard)) {
      way.given = true;
      return;
    }
    if (!takes(to)) continue;
    // A pane's body takes the keyboard only while it has it: its pane puts the keyboard back into its tab.
    const pane = to.closest<HTMLElement>('[data-testid="shell-pane"]')?.dataset.paneId;
    if (pane) {
      requestPaneFocus(pane);
      way.given = true;
      return;
    }
  }
  way.given = true;
  // Nothing left of the way: into the modal below, which Radix lets take it (its content is focusable).
  if (other !== null) {
    if (other instanceof HTMLElement) other.focus({ preventScroll: true, focusVisible: false });
    return;
  }
  keyboardIntoFocusedPane();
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
