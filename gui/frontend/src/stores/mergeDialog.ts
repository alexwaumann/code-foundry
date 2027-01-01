/**
 * What of the app's merge dialog (components/pr/MergeDialog.tsx) outlives one opening: the merge it
 * started, which belongs to its pull request (stores/prDialogRuns.ts says how such a run goes).
 */
import type { MergeMethodView } from "@/api/gh";
import { mergeArgs } from "@/lib/pr/merge";
import { notify } from "@/lib/notify";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { runCommandForResult } from "./commands";
import { createPrDialogRuns, type PrDialogOpening } from "./prDialogRuns";

/** What runs for each pull request: a merge, or turning auto-merge on (Merge when ready). */
const merges = createPrDialogRuns<"merge" | "auto">();

export const useMergeRunsStore = merges.useStore;

/** What runs for pr: a merge, turning auto-merge on, or nothing. */
export const mergeRunning = merges.running;

/** The merge dialog shows a pull request (while it is open), so that the outcome of a run for it lands there. */
export const showMerge = merges.show;

/**
 * The dialog's confirm: pr.merge with what it shows (`head`: the commit on screen), `auto` for
 * Merge when ready, as a run of its pull request (prDialogRuns). On success the dialog that shows
 * the pull request closes and the daemon's message is toasted ("Merged #N (sha)", the branch's
 * deletion under it); a refusal stays in that dialog, about the pull request as it was (`facts`),
 * or is toasted when none shows it.
 */
export function confirmMerge(from: PrDialogOpening, method: MergeMethodView, deleteBranch: boolean, auto: boolean, head: string, facts: string): Promise<void> {
  const { pr } = from;
  const n = String(pr.number);
  return merges.run(from, {
    what: auto ? "auto" : "merge",
    command: "pr.merge",
    args: mergeArgs(pr, method, deleteBranch, head, auto),
    facts,
    succeeded: (res) => {
      if (autoMergeOn(res.resultJson)) notifyMergesWhenReady(pr);
      else {
        const message = res.message || `Merged #${n}`;
        const [title = message, ...rest] = message.split("; ");
        notify({ level: "success", title, ...(rest.length > 0 ? { description: rest.join("; ") } : {}) });
      }
      return true;
    },
    overtaken: auto ? `auto-merge of #${n} was turned on by an earlier try` : `#${n} was merged by an earlier try`,
    failed: `Could not merge #${n}`,
  });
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
