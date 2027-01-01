/**
 * What of the app's merge dialog (components/pr/MergeDialog.tsx) outlives one opening: the merge it
 * started. A merge belongs to its pull request, not to one opening: closed while it runs, the dialog
 * lets it run, and a refusal that nothing shows then is toasted; the dialog opened again for it
 * meanwhile shows it running, sends no second one, and takes its outcome, and a later caller's ask
 * there hears that an earlier try did the work (unavailable), since the user closed nothing. The
 * dialog that shows a pull request says so (showMerge), so that the outcome lands there.
 */
import { create } from "zustand";
import type { MergeMethodView } from "@/api/gh";
import { mergeArgs } from "@/lib/pr/merge";
import { notify } from "@/lib/notify";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import type { AskedAnswer } from "./askedOpenDialog";
import { runCommandForResult } from "./commands";
import { pullRequestKey } from "./gh";

interface MergeRunsState {
  /**
   * What runs for each pull request (pullRequestKey): a merge, or turning auto-merge on (Merge
   * when ready), and the opening of the dialog that started it.
   */
  running: Readonly<Record<string, { what: "merge" | "auto"; opening: number }>>;
}

export const useMergeRunsStore = create<MergeRunsState>()(() => ({ running: {} }));

/** What runs for pr: a merge, turning auto-merge on, or nothing. */
export function mergeRunning(s: MergeRunsState, pr: PrRef): "merge" | "auto" | null {
  return s.running[pullRequestKey(pr.slug, pr.number)]?.what ?? null;
}

function setRunning(key: string, what: { what: "merge" | "auto"; opening: number } | null): void {
  useMergeRunsStore.setState((s) => {
    const { [key]: _was, ...rest } = s.running;
    return { running: what === null ? rest : { ...rest, [key]: what } };
  });
}

/** The opening of the merge dialog that shows a pull request now, and how it takes the outcome of a run for it. */
export interface MergeShowing {
  key: string;
  opening: number;
  /** A run merged it, or turned auto-merge on: why, when an earlier opening's try did it (unavailable to its caller); null for its own. */
  merged: (overtaken: string | null) => void;
  /** A run was refused (message; null: declined), about the pull request as it was then (facts). */
  refused: (message: string | null, facts: string) => void;
}

/** One at a time: the window has one merge dialog open. */
let showing: MergeShowing | null = null;

/** The dialog shows a pull request (while it is open); returns the way to say it no longer does. */
export function showMerge(shows: MergeShowing): () => void {
  showing = shows;
  return () => {
    if (showing === shows) showing = null;
  };
}

/** The opening whose confirm runs a merge: its number, its pull request, and the caller's ask it answers. */
export interface MergeOpening {
  opening: number;
  pr: PrRef;
  asked: AskedAnswer | null;
}

/**
 * The dialog's confirm: pr.merge with what it shows (`head`: the commit on screen), `auto` for
 * Merge when ready. The dialog asked, so the daemon does not ask again. On success the dialog that
 * shows the pull request closes and the daemon's message is toasted ("Merged #N (sha)", the
 * branch's deletion under it); a refusal stays in that dialog, about the pull request as it was
 * (`facts`), or is toasted when none shows it. A second press while one runs for that pull request
 * sends nothing, also from the dialog opened again for it. A caller's ask hears the result from the
 * daemon; a refusal that its opening no longer shows is told to it here (refused).
 */
export async function confirmMerge(from: MergeOpening, method: MergeMethodView, deleteBranch: boolean, auto: boolean, head: string, facts: string): Promise<void> {
  const { pr, asked } = from;
  const key = pullRequestKey(pr.slug, pr.number);
  if (useMergeRunsStore.getState().running[key]) return;
  setRunning(key, { what: auto ? "auto" : "merge", opening: from.opening });
  // Its end answers the caller, also once the dialog has closed.
  asked?.hold(true);
  const failed: { message: string | null } = { message: null };
  const res = await runCommandForResult("pr.merge", { ...mergeArgs(pr, method, deleteBranch, head, auto), ...asked?.args }, {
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
    if (autoMergeOn(res.resultJson)) notifyMergesWhenReady(pr);
    else {
      const message = res.message || `Merged #${String(pr.number)}`;
      const [title = message, ...rest] = message.split("; ");
      notify({ level: "success", title, ...(rest.length > 0 ? { description: rest.join("; ") } : {}) });
    }
    // The daemon answered the caller with this run.
    asked?.done();
    // Opened again for a later caller, which watched this run: the user closed nothing, and it
    // hears that an earlier try did the work (unavailable), not a no.
    here?.merged(mine ? null : auto ? `auto-merge of #${String(pr.number)} was turned on by an earlier try` : `#${String(pr.number)} was merged by an earlier try`);
    return;
  }
  // Still in place for the caller to wait on, or told to it now that nothing shows it.
  if (!(here && mine)) asked?.answer(failed.message === null ? "declined" : "refused", failed.message ?? undefined);
  if (here) {
    here.refused(failed.message, facts);
    return;
  }
  if (failed.message !== null) notify({ level: "error", title: `Could not merge #${String(pr.number)}`, description: failed.message });
}

/** Whether pr.merge's result says that auto-merge was turned on (MergeOutcome.autoMerge), not that it merged. */
function autoMergeOn(json: string): boolean {
  try {
    return (JSON.parse(json) as { autoMerge?: boolean }).autoMerge === true;
  } catch {
    return false;
  }
}

/**
 * What Merge when ready says, wherever the dialog opened (the palette, a page's ask): no question
 * before it, and Turn off in its toast, which turns auto-merge off as the user's own call.
 */
function notifyMergesWhenReady(pr: PrRef): void {
  const off = () => void runCommandForResult("pr.auto-merge", { repo: pr.slug, number: String(pr.number), on: "false" }, { undo: true });
  notify({ level: "success", title: `#${String(pr.number)} merges when it is ready`, action: { label: "Turn off", onClick: off } });
}
