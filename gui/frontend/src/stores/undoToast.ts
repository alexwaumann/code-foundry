/**
 * The one Undo toast: what this window just did, with the way back, which cmd+z runs while it
 * shows and Escape closes (keys/bindings.ts). A put-away shows it (stores/putAwayUndo.ts), and so
 * does a change in a draft that took text out (stores/compose.ts). Every one has the same id, so a
 * newer one replaces the one showing, and cmd+z undoes only that.
 */
import type { ReactNode } from "react";
import { dismissNotice, notify, type ChordWorks, type NoticeButton, type NoticeLevel } from "@/lib/notify";

/** The one id every undo toast has: a newer one replaces the one showing. */
export const UNDO_TOAST_ID = "put-away-undo";
/** The key that runs its Undo while it shows (keys/bindings.ts). */
export const UNDO_CHORD = "cmd+z";

/** What an undo toast says, and its way back. */
export interface UndoToast {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  level?: NoticeLevel | "neutral";
  position?: "bottom-left";
  undo: () => void;
  /** Buttons after Undo, which stays the first and strong one (Go to space after a move). */
  more?: readonly NoticeButton[];
  /** Called once it closes, however (not when a newer one replaces it). */
  onClose?: () => void;
  /**
   * The dialog on top of the window when the change was made (lib/modalFocus.ts topModal), which
   * the change was made in: cmd+z is the toast's there as long as that dialog is still the one on
   * top (keys/bindings.ts undoTakes). Left out, the change was made outside a dialog, and cmd+z
   * under one is that dialog's.
   */
  madeIn?: Element | null;
}

/** The toast showing; null while none shows. */
let showing: UndoToast | null = null;

/** A text field was edited while the toast shows: cmd+z there is the field's again (keys/bindings.ts). */
let edited = false;

/** The dialog the showing toast's change was made in (UndoToast.madeIn), until it closes. */
let madeIn: Element | null = null;

/** Whether an undo toast shows (keys/bindings.ts gives it cmd+z and Escape then). */
export function undoShowing(): boolean {
  return showing !== null;
}

/** An `input` event in the window (typing, paste, IME): while a toast shows, its cmd+z yields to the field from now on. */
export function noteFieldEdit(): void {
  if (!showing || edited) return;
  edited = true;
  keyMoved();
}

/**
 * Whether cmd+z, pressed where the keyboard is, reaches the toast: keys/bindings.ts says it
 * (undoTakes), by the rule its key handler follows. Until it does, every key would.
 */
let keyRule: (target: Element | null) => boolean = () => true;

/** Gives the rule of where cmd+z reaches the toast; returns its withdrawal. */
export function setUndoKeyRule(rule: (target: Element | null) => boolean): () => void {
  keyRule = rule;
  keyMoved();
  return () => {
    if (keyRule === rule) keyRule = () => true;
  };
}

/**
 * The toast's chord is drawn only while cmd+z reaches it: not under a dialog or the palette (but
 * the one its change was made in), nor in a field typed in since it showed, where cmd+z is that
 * dialog's or field's. So it never offers a key that would do nothing. Where the keyboard goes and what opens over the window are followed
 * only while a toast shows.
 */
let keyReaches = false;
const keyListeners = new Set<() => void>();
const undoKey: ChordWorks = {
  // Read from the screen as the toast draws, not from the last change heard: right from the
  // first frame, whatever closed or opened in the same moment.
  now: keyReachesNow,
  subscribe: (changed) => {
    keyListeners.add(changed);
    return () => {
      keyListeners.delete(changed);
    };
  },
};

function keyReachesNow(): boolean {
  return showing !== null && keyRule(typeof document === "undefined" ? null : document.activeElement);
}

function keyMoved(): void {
  const reaches = keyReachesNow();
  if (reaches === keyReaches) return;
  keyReaches = reaches;
  for (const changed of keyListeners) changed();
}

let unfollow: (() => void) | null = null;

function followKeyboard(): void {
  if (unfollow || typeof document === "undefined") return;
  // The focus has left by focusout and not arrived yet: the keyboard is where it goes next.
  const left = () => {
    queueMicrotask(keyMoved);
  };
  // A dialog or the palette opening over the window, or closing (lib/modalFocus.ts topModal).
  const layers = new MutationObserver(keyMoved);
  layers.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state"] });
  document.addEventListener("focusin", keyMoved, true);
  document.addEventListener("focusout", left, true);
  unfollow = () => {
    layers.disconnect();
    document.removeEventListener("focusin", keyMoved, true);
    document.removeEventListener("focusout", left, true);
  };
}

/** The toast showing changed: follow the keyboard while one shows. */
function showingChanged(): void {
  if (showing) followKeyboard();
  else {
    madeIn = null;
    unfollow?.();
    unfollow = null;
  }
  keyMoved();
}

/** Whether a field was edited since the toast showing appeared. */
export function undoFieldEdited(): boolean {
  return edited;
}

/**
 * The dialog the showing toast's change was made in, while it is still open; null for a change
 * made outside a dialog, and once that dialog has closed. A dialog that closes is gone for good:
 * were the same element shown again, it would be a dialog opened after the change.
 */
export function undoMadeIn(): Element | null {
  if (madeIn && (!madeIn.isConnected || madeIn.getAttribute("data-state") !== "open")) madeIn = null;
  return madeIn;
}

/** Shows t in place of the toast showing; returns its withdrawal, which closes it while it still shows. */
export function showUndoToast(t: UndoToast): () => void {
  showing = t;
  edited = false;
  madeIn = t.madeIn ?? null;
  showingChanged();
  const undo: NoticeButton = {
    label: "Undo",
    chord: UNDO_CHORD,
    chordWorks: undoKey,
    onClick: () => {
      runUndo();
    },
  };
  notify({
    level: t.level ?? "neutral",
    id: UNDO_TOAST_ID,
    ...(t.position && { position: t.position }),
    ...(t.icon !== undefined && { icon: t.icon }),
    title: t.title,
    ...(t.description !== undefined && { description: t.description }),
    ...(t.more?.length ? { buttons: [undo, ...t.more] } : { action: undo }),
    closable: true,
    onClose: () => {
      if (showing === t) {
        showing = null;
        showingChanged();
      }
      t.onClose?.();
    },
  });
  return () => {
    if (showing === t) dismissUndo();
  };
}

/** Runs the showing toast's Undo and closes it; false when none shows. */
export function runUndo(): boolean {
  const t = showing;
  if (!t) return false;
  showing = null;
  showingChanged();
  dismissNotice(UNDO_TOAST_ID);
  t.undo();
  return true;
}

/** Closes the showing undo toast; false when none shows. */
export function dismissUndo(): boolean {
  if (!showing) return false;
  showing = null;
  showingChanged();
  dismissNotice(UNDO_TOAST_ID);
  return true;
}
