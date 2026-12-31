/**
 * The one Undo toast: what this window just did, with the way back, which cmd+z runs while it
 * shows and Escape closes (keys/bindings.ts). A put-away shows it (stores/putAwayUndo.ts), and so
 * does a change in a draft that took text out (stores/compose.ts). Every one has the same id, so a
 * newer one replaces the one showing, and cmd+z undoes only that.
 */
import type { ReactNode } from "react";
import { dismissNotice, notify, type NoticeLevel } from "@/lib/notify";

/** The one id every undo toast has: a newer one replaces the one showing. */
export const UNDO_TOAST_ID = "put-away-undo";
/** How long it shows (sonner pauses the timer while the pointer is over it). */
export const UNDO_MS = 5000;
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
  /** Called once it closes, however (not when a newer one replaces it). */
  onClose?: () => void;
}

/** The toast showing; null while none shows. */
let showing: UndoToast | null = null;

/** A text field was edited while the toast shows: cmd+z there is the field's again (keys/bindings.ts). */
let edited = false;

/** Whether an undo toast shows (keys/bindings.ts gives it cmd+z and Escape then). */
export function undoShowing(): boolean {
  return showing !== null;
}

/** An `input` event in the window (typing, paste, IME): while a toast shows, its cmd+z yields to the field from now on. */
export function noteFieldEdit(): void {
  if (showing) edited = true;
}

/** Whether a field was edited since the toast showing appeared. */
export function undoFieldEdited(): boolean {
  return edited;
}

/** Shows t in place of the toast showing; returns its withdrawal, which closes it while it still shows. */
export function showUndoToast(t: UndoToast): () => void {
  showing = t;
  edited = false;
  notify({
    level: t.level ?? "neutral",
    id: UNDO_TOAST_ID,
    ...(t.position && { position: t.position }),
    ...(t.icon !== undefined && { icon: t.icon }),
    title: t.title,
    ...(t.description !== undefined && { description: t.description }),
    action: {
      label: "Undo",
      chord: UNDO_CHORD,
      onClick: () => {
        runUndo();
      },
    },
    closable: true,
    duration: UNDO_MS,
    onClose: () => {
      if (showing === t) showing = null;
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
  dismissNotice(UNDO_TOAST_ID);
  t.undo();
  return true;
}

/** Closes the showing undo toast; false when none shows. */
export function dismissUndo(): boolean {
  if (!showing) return false;
  showing = null;
  dismissNotice(UNDO_TOAST_ID);
  return true;
}
