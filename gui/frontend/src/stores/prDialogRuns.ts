/**
 * A run that a pull request's dialog starts and that outlives it: the merge, review and comment
 * dialogs' (stores/mergeDialog.ts, stores/prTextDialog.ts). A run belongs to its pull request, not
 * to one opening. Closed while it runs, the dialog lets it run, and a refusal that nothing shows
 * then is toasted. The dialog opened again for that pull request meanwhile shows it running, sends
 * no second one, and takes its outcome; a later caller's ask there hears that an earlier try did
 * the work (unavailable), since the user closed nothing. The dialog that shows a pull request says
 * so (show), so that the outcome lands there.
 */
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { notify } from "@/lib/notify";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import type { AskedAnswer } from "./askedOpenDialog";
import { runCommandForResult, type CommandResult } from "./commands";
import { pullRequestKey } from "./gh";

/** The opening of a dialog whose confirm starts a run: its number, its pull request, and the caller's ask it answers. */
export interface PrDialogOpening {
  opening: number;
  pr: PrRef;
  asked: AskedAnswer | null;
}

/** The opening that shows a pull request now, and how it takes the outcome of a run for it. */
export interface PrDialogShowing {
  key: string;
  opening: number;
  /** A run did the work and the dialog is done: why, when an earlier opening's try did it (unavailable to its caller); null for its own. */
  landed: (overtaken: string | null) => void;
  /** A run was refused (message; null: declined), about the pull request as it was then (facts). */
  refused: (message: string | null, facts: string) => void;
}

/** One run: what it is (what the dialog says while it runs), what it sends, and what it says. */
export interface PrDialogRun<W> {
  what: W;
  command: string;
  args: Record<string, string>;
  /** The facts of the pull request as the dialog showed it, which a refusal is about. */
  facts: string;
  /** It succeeded: says so, and whether the dialog that shows the pull request is done with it. */
  succeeded: (res: CommandResult) => boolean;
  /** Why a later caller's ask there did nothing: an earlier try did the work. */
  overtaken: string;
  /** The title of the toast of a refusal that no dialog shows. */
  failed: string;
}

export interface PrDialogRunsState<W> {
  /** What runs for each pull request (pullRequestKey), and the opening of the dialog that started it. */
  running: Readonly<Record<string, { what: W; opening: number }>>;
}

export interface PrDialogRuns<W> {
  useStore: UseBoundStore<StoreApi<PrDialogRunsState<W>>>;
  /** What runs for pr, or null. */
  running: (s: PrDialogRunsState<W>, pr: PrRef) => W | null;
  /** The dialog shows a pull request (while it is open); returns the way to say that it no longer does. */
  show: (showing: PrDialogShowing) => () => void;
  /**
   * The dialog's confirm: the command with the ask's args. The dialog asked, so the daemon does not
   * ask again. A second one while one runs for that pull request sends nothing, also from the
   * dialog opened again for it, and so does one whose dialog has closed since. A caller's ask hears
   * the result from the daemon; a refusal that its opening no longer shows is told to it here
   * (refused).
   */
  run: (from: PrDialogOpening, run: PrDialogRun<W>) => Promise<void>;
}

/** The runs of one kind of dialog, which the window has one of at a time. */
export function createPrDialogRuns<W>(): PrDialogRuns<W> {
  const useStore = create<PrDialogRunsState<W>>()(() => ({ running: {} }));
  let showing: PrDialogShowing | null = null;

  function setRunning(key: string, what: { what: W; opening: number } | null): void {
    useStore.setState((s) => {
      const { [key]: _was, ...rest } = s.running;
      return { running: what === null ? rest : { ...rest, [key]: what } };
    });
  }

  const shows = (opening: number): boolean => showing?.opening === opening;

  async function run(from: PrDialogOpening, r: PrDialogRun<W>): Promise<void> {
    const { pr, asked } = from;
    const key = pullRequestKey(pr.slug, pr.number);
    // Closed while its confirm waited (for dictation's last phrase): the user's no, nothing is sent.
    if (!shows(from.opening) || useStore.getState().running[key]) return;
    setRunning(key, { what: r.what, opening: from.opening });
    // Its end answers the caller, also once the dialog has closed.
    asked?.hold(true);
    const failed: { message: string | null } = { message: null };
    const res = await runCommandForResult(r.command, { ...r.args, ...asked?.args }, {
      quiet: true,
      asked: true,
      onError: (message) => {
        failed.message = message;
      },
      expected: () => true,
    });
    setRunning(key, null);
    asked?.hold(false);
    // The dialog that shows this pull request now, the one that ran it or opened again for it,
    // takes the outcome; another pull request's is left alone.
    const here = showing?.key === key ? showing : null;
    const mine = here?.opening === from.opening;
    if (res) {
      const over = r.succeeded(res);
      // The daemon answered the caller with this run.
      asked?.done();
      // Opened again for a later caller, which watched this run: the user closed nothing, and it
      // hears that an earlier try did the work (unavailable), not a no.
      if (over) here?.landed(mine ? null : r.overtaken);
      return;
    }
    // Still in place for the caller to wait on, or told to it now that nothing shows it.
    if (!(here && mine)) asked?.answer(failed.message === null ? "declined" : "refused", failed.message ?? undefined);
    if (here) {
      here.refused(failed.message, r.facts);
      return;
    }
    if (failed.message !== null) notify({ level: "error", title: r.failed, description: failed.message });
  }

  return {
    useStore,
    running: (s, pr) => s.running[pullRequestKey(pr.slug, pr.number)]?.what ?? null,
    show: (next) => {
      showing = next;
      return () => {
        if (showing === next) showing = null;
      };
    },
    run,
  };
}
