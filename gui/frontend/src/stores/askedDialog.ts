/**
 * The app's dialogs that a caller's ask waits for (internal/command/dialog.go). The daemon names
 * the dialog and the one window that shows it in a ShowView's params (id, window). That window's
 * dialog ends the wait: its own run of the command with `dialog` and `window` answers with the
 * action's result, and dialog.answered says what else became of it (done, declined, started,
 * stopped), that the user closed it after the refusal that it showed (refused, with it), or that
 * the window shows that dialog already (busy) or opened it for a thread (shown).
 * A window that could not show the dialog declines with its reason (couldNotShow), which the
 * caller hears as unavailable and not as the user's act. A ShowView without an id is a dialog that
 * nobody waits for.
 */
import { currentClientId } from "@/api/events";
import { notify } from "@/lib/notify";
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
 * `open` gives null when it opens the dialog, else why it cannot, which the caller hears.
 */
export function openAsked(params: Readonly<Record<string, string>> | undefined, isOpen: () => boolean, open: (asked: AskedDialog | null) => string | null): void {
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
      const why = open(null);
      if (why === null) answerAsked(asked, "shown");
      else couldNotShow(asked, why);
      return;
    }
    const why = open(asked);
    if (why !== null) couldNotShow(asked, why);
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
export function answerAsked(asked: AskedDialog | null, answer: "done" | "declined" | "refused" | "gone" | "nothing" | "started" | "stopped" | "busy" | "shown", value?: string): void {
  if (!asked) return;
  void runCommandForResult("dialog.answered", { dialog: asked.id, window: asked.window, answer, ...(value && { value }) }, { quiet: true, expected: () => true });
}

/**
 * The window could not show the dialog that a caller waits for: declined with the reason, which
 * the daemon tells the caller as unavailable. Declined without one is the user's own act.
 */
export function couldNotShow(asked: AskedDialog | null, why: string): void {
  answerAsked(asked, "declined", why);
}

/** How each dialog that the daemon may close is closed, by its id: each says whether the user had it on screen. */
const closers = new Map<string, (said: string) => boolean>();

function onClose(id: string, close: (said: string) => boolean): () => void {
  closers.set(id, close);
  return () => {
    if (closers.get(id) === close) closers.delete(id);
  };
}

/**
 * Registers how the dialog for `asked` closes when its caller goes (ShowView dialog.close);
 * returns the unregister. Nothing for a dialog nobody waits for. It is on screen while it is open.
 */
export function onAskedClose(asked: AskedDialog | null, close: () => void): () => void {
  if (!asked) return () => {};
  return onClose(asked.id, () => {
    close();
    return true;
  });
}

/**
 * Registers how the dialog of a page's question `id` closes when the daemon ends it because its
 * page went (ShowView dialog.close); returns the unregister, which runs once the dialog is down.
 * `close` takes it down, hears what the window tells the user, and says whether it was on screen
 * rather than waiting its turn.
 */
export function onQuestionClose(id: string, close: (said: string) => boolean): () => void {
  return onClose(id, close);
}

/**
 * ShowView dialog.close: the caller went before the user answered, so its dialog closes. One that
 * the user had on screen closes with a word of why (`said`): one that waited its turn, or that the
 * window took down itself (the user closed the page's tab), says nothing.
 */
export function closeAsked(params: Readonly<Record<string, string>> | undefined): void {
  if (!params?.id || params.window !== currentClientId()) return;
  const close = closers.get(params.id);
  closers.delete(params.id);
  const said = params.said ?? "";
  if (close?.(said) && said) notify({ level: "info", title: said });
}
