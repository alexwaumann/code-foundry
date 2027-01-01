/**
 * A caller's ask in the daemon (stores/askedDialog.ts) answered by a dialog that openDialog shows
 * (lib/openDialog.ts). What the daemon and the caller hear is what they heard before: busy when the
 * dialog is open already, declined when the user closes it, refused with the refusal it shows, and
 * nothing when the daemon closed it itself (its caller went: aborted) or when the dialog's own run
 * answered (askedArgs). A window that could not show it declines with why, as unavailable.
 */
import { openDialog, openedDialogs, type DialogDefinition, type OpenDialogOptions } from "@/lib/openDialog";
import { DialogError, type DialogResult } from "@/lib/dialogResult";
import { answerAsked, askedArgs, couldNotShow, onAskedClose, openAsked, type AskedDialog } from "./askedDialog";

/** The caller's ask, as a dialog sees it: how its run answers, and what a close says. */
export class AskedAnswer {
  readonly asked: AskedDialog;
  #refusal: string | null = null;
  #did: string | null = null;
  #held = false;
  #done = false;

  constructor(asked: AskedDialog) {
    this.asked = asked;
  }

  /** What makes the dialog's own run the caller's answer: its dialog and window. */
  get args(): Record<string, string> {
    return askedArgs(this.asked);
  }

  /** The refusal that the dialog shows now, which a close answers with (refused); null when none shows. */
  showing(refusal: string | null): void {
    this.#refusal = refusal;
  }

  /** What the dialog has done for the caller so far, which a close answers with (done, it as the value) ahead of a refusal; null for nothing yet. */
  did(value: string | null): void {
    this.#did = value;
  }

  /** While a run of the dialog's own is under way, that run answers as it ends, and a close says nothing. */
  hold(held: boolean): void {
    this.#held = held;
  }

  /** The caller had its answer from the dialog's run: a close says nothing after it. */
  done(): void {
    this.#done = true;
  }

  /** Answers the caller now, and only once. */
  answer(answer: Parameters<typeof answerAsked>[1], value?: string): void {
    if (this.#done) return;
    this.#done = true;
    answerAsked(this.asked, answer, value);
  }

  /** The dialog could not do what the caller asked, for a reason that is not the user's: unavailable, with why. */
  unavailable(why: string): void {
    if (this.#done) return;
    this.#done = true;
    couldNotShow(this.asked, why);
  }

  /** The user closed it: done with what it did, else refused with the refusal that it shows, else declined; nothing while its run answers. */
  closed(): void {
    if (this.#held) return;
    if (this.#did !== null) this.answer("done", this.#did);
    else this.answer(this.#refusal === null ? "declined" : "refused", this.#refusal ?? undefined);
  }

  /**
   * The user started (on) or ended (off) the dialog's own work, which the caller then waits for: no
   * answer yet, and nothing once it had one. The daemon does not close a dialog whose work runs when
   * its caller goes (windowdialog's Close), so the work goes on there.
   */
  working(on: boolean): void {
    if (this.#done) return;
    answerAsked(this.asked, on ? "started" : "stopped");
  }
}

/**
 * Opens a dialog that a ShowView names, as openAsked does: with the caller's ask when one waits (the
 * window named only), else in the window that acts. `props` makes its props from the ask (null for
 * none), or says why it cannot open (a string), which the caller hears as unavailable.
 */
export function openAskedDialog<P, R>(
  params: Readonly<Record<string, string>> | undefined,
  definition: DialogDefinition<P, R>,
  props: (asked: AskedAnswer | null) => P | string,
  options: OpenDialogOptions = {},
): void {
  const isOpen = () => openedDialogs.getState().some((e) => e.open && e.definition === (definition as unknown));
  openAsked(params, isOpen, (asked) => {
    const answer = asked ? new AskedAnswer(asked) : null;
    const made = props(answer);
    if (typeof made === "string") return made;
    void showAsked(definition, made, answer, options);
    return null;
  });
}

/**
 * Shows it, and tells the caller what became of it. The daemon closing it takes it back (aborted):
 * the caller is gone. Gives the result, or null when openDialog turned the call down (busy, or it
 * could not show), which the caller has heard. A resolved result answers nothing: the caller's ask
 * stays open, so that the opener's own run with it (AskedAnswer.args) is its answer.
 */
export async function showAsked<P, R>(definition: DialogDefinition<P, R>, props: P, answer: AskedAnswer | null, options: OpenDialogOptions = {}): Promise<DialogResult<R> | null> {
  const taken = new AbortController();
  const stop = onAskedClose(answer?.asked ?? null, () => {
    taken.abort();
  });
  try {
    const result = await openDialog(definition, props, { ...options, signal: taken.signal });
    if (result.status === "cancelled" && result.reason !== "aborted") answer?.closed();
    return result;
  } catch (err) {
    if (!(err instanceof DialogError)) throw err;
    if (err.code === "busy") answer?.answer("busy");
    else answer?.unavailable(err.message);
    return null;
  } finally {
    stop();
  }
}
