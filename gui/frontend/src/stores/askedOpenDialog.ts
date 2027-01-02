/**
 * A caller's ask in the daemon (stores/askedDialog.ts) answered by a dialog that openDialog shows
 * (lib/openDialog.ts). What the daemon and the caller hear is what they heard before: busy when the
 * dialog is open already, declined when the user closes it, refused with the refusal it shows, and
 * nothing when the daemon closed it itself (its caller went: aborted) or when the dialog's own run
 * answered (askedArgs). A window that could not show it declines with why, as unavailable; one that
 * closed because what it asked about went answers gone, which the caller hears as cancelled; one
 * that finds nothing to ask before it shows answers nothing, which the caller hears as the command's
 * answer with nothing done.
 */
import { useEffect, useState } from "react";
import { pageFailure } from "@/api/pageFailure";
import { openDialog, openedDialogs, useDialogShown, type DialogDefinition, type OpenDialogOptions } from "@/lib/openDialog";
import { DialogError, type DialogResult } from "@/lib/dialogResult";
import { notify } from "@/lib/notify";
import { answerAsked, askedArgs, couldNotShow, onAskedClose, openAsked, type AskedDialog } from "./askedDialog";
import { runCommandForResult, type CommandResult, type RunOptions } from "./commands";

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

  /**
   * What the dialog asked about went, or another run did what it asks, while it showed: it closes
   * with nothing left to ask. The caller hears cancelled with why, which pages keep quiet about: not
   * unavailable, since the dialog did show, and not declined, since the user said nothing.
   */
  gone(why: string): void {
    if (this.#done) return;
    this.#done = true;
    answerAsked(this.asked, "gone", why);
  }

  /**
   * There is nothing to ask by the time the window would show it (worktree.cleanup: none would go
   * now): it does not open, and the caller hears the command's answer with nothing done, ok, as
   * when the daemon finds so first (AppDialog.Nothing). Not unavailable: nothing is wrong.
   */
  nothing(): void {
    if (this.#done) return;
    this.#done = true;
    answerAsked(this.asked, "nothing");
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
 * Closes a dialog whose subject went while it showed (`present` turned false: the CLI, a thread or
 * another window removed it), as there is nothing left to ask. A caller's ask hears `why`
 * (AskedAnswer.gone), as when another run got there first (components/pr/usePrDialog.ts). Not while
 * `running`, the dialog's own run, which may remove the subject itself and answers as it ends.
 */
export function useClosesWhenGone(present: boolean, running: boolean, asked: AskedAnswer | null, why: string, close: () => void): void {
  const shown = useDialogShown();
  // Gone only after it was there: a dialog drawn before its subject arrives waits for it.
  const [seen, setSeen] = useState(present);
  if (present && !seen) setSeen(true);
  const gone = seen && !present;
  useEffect(() => {
    if (!gone || running || !shown()) return;
    asked?.gone(why);
    close();
  }, [gone, running, shown, asked, why, close]);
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

/**
 * How a dialog's run ended: done with what it gave, or refused with the daemon's words (null:
 * cancelled, as when the user said no to a question it asked). `changed`: the daemon refused as
 * what the dialog showed has moved on since (the code changed), so the dialog reads it again.
 */
export type AskedRun<T> = { ok: true; value: T } | { ok: false; refusal: string | null; changed?: boolean };

export interface RunAskedOptions<T> {
  /** Whether the dialog still shows (useDialogShown), read once the run has ended. */
  shows: () => boolean;
  /** The title of the toast of a refusal that no dialog shows any more: "Could not …". */
  failed: string;
  /** Whether another opening of the dialog shows the refusal (opened again for the same thing): the caller hears it, with no toast. */
  shownElsewhere?: () => boolean;
  /**
   * The value the window answers the caller with, for a run that is not the caller's command (it
   * takes no AskedAnswer.args): "project:<id>". Left out, the daemon's run of the caller's command
   * answered the caller itself.
   */
  answer?: (value: T) => string;
}

/**
 * A run of the dialog's own whose end answers its caller, also once the user has closed the dialog:
 * held while it runs, so that a close says nothing. Done: the caller had its answer (the daemon's, or
 * `answer`'s). Refused while the dialog still shows: given back, for the dialog to show in place,
 * and a later close answers with it (AskedAnswer.showing); a new run takes the last one's away. A
 * dialog that drops a refusal from the screen otherwise (an edit makes it stale) says so with
 * showing(null). Refused once it has gone: answerRefusal. `run` gets the arguments that make a
 * command the caller's answer (AskedAnswer.args).
 */
export async function runAsked<T>(asked: AskedAnswer | null, run: (args: Readonly<Record<string, string>>) => Promise<AskedRun<T>>, o: RunAskedOptions<T>): Promise<AskedRun<T>> {
  asked?.showing(null);
  asked?.hold(true);
  let end: AskedRun<T>;
  try {
    end = await run(asked?.args ?? {});
  } finally {
    asked?.hold(false);
  }
  if (end.ok) {
    if (o.answer) asked?.answer("done", o.answer(end.value));
    else asked?.done();
  } else if (o.shows()) asked?.showing(end.refusal);
  else answerRefusal(asked, end.refusal, o.shownElsewhere?.() ? null : o.failed);
  return end;
}

/**
 * A refusal that the caller's dialog no longer shows: the caller hears it (refused; declined for a
 * cancel), and a toast titled `failed` says it, whether or not a caller waits (null: something else
 * on screen shows it).
 */
export function answerRefusal(asked: AskedAnswer | null, refusal: string | null, failed: string | null): void {
  asked?.answer(refusal === null ? "declined" : "refused", refusal ?? undefined);
  if (refusal !== null && failed !== null) notify({ level: "error", title: failed, description: refusal });
}

/**
 * The usual run for runAsked: one command, with no success toast, and its refusal given back rather
 * than toasted (runAsked toasts it once nothing shows it). A null result without a refusal is a cancel.
 */
export async function commandRun(name: string, args: Record<string, string>, opts: Omit<RunOptions, "quiet" | "onError" | "expected"> = {}): Promise<AskedRun<CommandResult>> {
  // Set by onError, which control flow does not follow.
  let refusal = null as string | null;
  let changed = false as boolean;
  const res = await runCommandForResult(name, args, {
    ...opts,
    quiet: true,
    onError: (m, err) => {
      refusal = m;
      changed = pageFailure(err).code === "changed";
    },
    expected: () => true,
  });
  if (res) return { ok: true, value: res };
  return changed ? { ok: false, refusal, changed } : { ok: false, refusal };
}
