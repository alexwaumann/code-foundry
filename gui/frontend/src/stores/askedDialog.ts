/**
 * The app's dialogs that a caller's ask waits for (internal/command/dialog.go). The daemon names
 * the dialog and the one window that shows it in a ShowView's params (id, window). That window's
 * dialog ends the wait: its own run of the command with `dialog` and `window` answers with the
 * action's result, and dialog.answered says what else became of it (done, declined, started,
 * stopped), or that the window shows that dialog already (busy) or opened it for a thread (shown).
 * A ShowView without an id is a dialog that nobody waits for.
 */
import { currentClientId } from "@/api/events";
import { runCommandForResult } from "./commands";
import { isActingWindow } from "./windowFocus";

/** The dialog a caller waits for: the daemon's id for it, and this window. */
export interface AskedDialog {
  id: string;
  window: string;
}

/**
 * Opens a dialog that a ShowView names in the window that shows it: with the ask when a caller
 * waits (only the window named), else in the window that acts (as thread.move). A dialog that is
 * open already (`isOpen`) stays as it is, with whatever the user put in it: the caller hears that
 * it is busy. A thread's ask (`ack`) is told at once that it opened, and nobody waits for it.
 */
export function openAsked(params: Readonly<Record<string, string>> | undefined, isOpen: () => boolean, open: (asked: AskedDialog | null) => void): void {
  const id = params?.id ?? "";
  if (id) {
    const window = currentClientId();
    if (!window || params?.window !== window) return;
    const asked = { id, window };
    if (isOpen()) {
      answerAsked(asked, "busy");
      return;
    }
    if (params.ack === "true") {
      answerAsked(asked, "shown");
      open(null);
      return;
    }
    open(asked);
    return;
  }
  void isActingWindow().then((acts) => {
    if (acts && !isOpen()) open(null);
  });
}

/** The arguments that make a dialog's own run its answer: none for a dialog nobody waits for. */
export function askedArgs(asked: AskedDialog | null): Record<string, string> {
  return asked ? { dialog: asked.id, window: asked.window } : {};
}

/**
 * dialog.answered for the dialog a caller waits for. An answer after the caller stopped waiting
 * changes nothing, and the daemon refuses it quietly.
 */
export function answerAsked(asked: AskedDialog | null, answer: "done" | "declined" | "started" | "stopped" | "busy" | "shown", value?: string): void {
  if (!asked) return;
  void runCommandForResult("dialog.answered", { dialog: asked.id, window: asked.window, answer, ...(value && { value }) }, { quiet: true, expected: () => true });
}

const closers = new Map<string, () => void>();

/**
 * Registers how the dialog for `asked` closes when its caller goes (ShowView dialog.close);
 * returns the unregister. Nothing for a dialog nobody waits for.
 */
export function onAskedClose(asked: AskedDialog | null, close: () => void): () => void {
  if (!asked) return () => {};
  closers.set(asked.id, close);
  return () => {
    if (closers.get(asked.id) === close) closers.delete(asked.id);
  };
}

/** ShowView dialog.close: the caller went before the user answered, so its dialog closes. */
export function closeAsked(params: Readonly<Record<string, string>> | undefined): void {
  if (!params?.id || params.window !== currentClientId()) return;
  const close = closers.get(params.id);
  closers.delete(params.id);
  close?.();
}
