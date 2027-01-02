/**
 * A caller's ask (stores/askedDialog.ts) that the palette's prompt of one command answers: a page
 * that asks for project.locate's folder step has the palette open at that command's folder prompt,
 * with the project given in its context. The palette's run of the command is the answer (it
 * carries `dialog` and `window`). The palette closing any other way is the user's close: Escape, a
 * click outside, going back out of the first step, or ⌘K afresh. The caller going closes the
 * palette (ShowView dialog.close), and the subject going while it shows answers gone.
 *
 * One ask at a time: the palette is one, and a window whose palette is open answers busy before
 * this opens (openAsked).
 */
import type { UiContextView } from "@/api/command";
import { AskedAnswer, commandRun, runAsked } from "./askedOpenDialog";
import { onAskedClose, type AskedDialog } from "./askedDialog";
import { useUiStore } from "./ui";

interface PaletteAsk {
  command: string;
  answer: AskedAnswer;
  /** The context the palette opened with, by identity: a palette open with any other is another opening. */
  context: UiContextView;
  /** The title of the toast of a refused run: "Could not …". */
  failed: string;
  stop: () => void;
}

let current: PaletteAsk | null = null;

/** Whether the palette still shows the opening that `ask` made: its command list or prompts, in its context. */
function shows(ask: PaletteAsk): boolean {
  const { palette } = useUiStore.getState();
  return palette.open && palette.page === "commands" && palette.context === ask.context;
}

/** Lets go of the ask without answering it: the caller had, or is to have, its answer elsewhere. */
function release(): PaletteAsk | null {
  const ask = current;
  current = null;
  ask?.stop();
  return ask;
}

/** What a prompt asks about, which may go while it shows, and how its refused run is told. */
export interface PaletteAskSubject {
  /** Whether it is still there. */
  present: () => boolean;
  /** Hears the stores that `present` reads change; returns the unsubscribe. */
  subscribe: (changed: () => void) => () => void;
  /** What the caller hears once it has gone. */
  goneWhy: string;
  /** The title of the toast of a refused run: "Could not …". */
  failed: string;
}

/** Opens the palette at `command`'s prompts in `context`, for the caller's ask when one waits. */
export function openPaletteAsk(command: string, context: UiContextView, asked: AskedDialog | null, subject: PaletteAskSubject): void {
  release()?.answer.closed();
  useUiStore.getState().openPalette("", command, context);
  if (!asked) return;
  const answer = new AskedAnswer(asked);
  const ask: PaletteAsk = { command, answer, context, failed: subject.failed, stop: () => {} };
  const stopUi = useUiStore.subscribe(() => {
    if (current !== ask || shows(ask)) return;
    release();
    answer.closed();
  });
  const stopGone = subject.subscribe(() => {
    if (current !== ask || subject.present()) return;
    release();
    answer.gone(subject.goneWhy);
    useUiStore.getState().closePalette(true);
  });
  // The caller went: the daemon has closed the ask, which hears nothing more.
  const stopClose = onAskedClose(asked, () => {
    if (current !== ask) return;
    release();
    useUiStore.getState().closePalette(true);
  });
  ask.stop = () => {
    stopUi();
    stopGone();
    stopClose();
  };
  current = ask;
}

/** The palette's run of the command with the values its prompts gave, in the palette's context. */
export type PaletteAskRun = (values: Readonly<Record<string, string>>, ctx: UiContextView) => Promise<void>;

/**
 * The caller's ask for the palette's run of `command`, taken from the palette so that its closing
 * is no close of the ask: the run that answers it. Null when the palette answers none.
 *
 * The daemon's run with the ask's dialog and window answers the caller with the result. The
 * palette has closed by the time it ends, so a refusal is toasted, and the caller hears that the
 * user closed the step after it (runAsked), which a page keeps quiet about: no second telling.
 */
export function takePaletteAsk(command: string): PaletteAskRun | null {
  if (current?.command !== command || !shows(current)) return null;
  const ask = release();
  if (!ask) return null;
  return async (values, ctx) => {
    await runAsked(ask.answer, (args) => commandRun(command, { ...values, ...args }, { ctx }), { shows: () => false, failed: ask.failed });
  };
}

/** Whether the palette's prompts of `command` answer a caller's ask: going back out of the first step then closes the palette. */
export function paletteAnswers(command: string): boolean {
  return current?.command === command && shows(current);
}
