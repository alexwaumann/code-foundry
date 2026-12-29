/**
 * The palette's Merge Pull Request… and Review Pull Request… (pr.merge.pick, pr.review.pick, the
 * window's own): Go to Pull Request as a pick of the open pull requests, in groups, with those
 * that cannot be merged or reviewed now dimmed and the reason (lib/pr/palettePick.ts). The pick
 * opens the merge or the review dialog, which then has Pick another to come back here. The row
 * of the pull request in front ("Merge #142 …") is pr.merge's, and its dialog has Pick another too.
 */
import { prKey } from "@/lib/knownPrs";
import { mergeGroups, mergeReason, reviewGroups, reviewReason } from "@/lib/pr/palettePick";
import { getUiContext } from "./context";
import { pickPullRequest } from "./gotoPick";
import { openMergeDialog } from "./mergeDialog";
import { openReviewDialog } from "./reviewDialog";
import { useThreadsStore } from "./threads";

/** The keys (prKey) of the pull requests that the thread in front links; none outside a thread. */
function threadPullRequests(): ReadonlySet<string> {
  const id = getUiContext().activeThreadId;
  const links = id ? (useThreadsStore.getState().byId[id]?.linkedPullRequests ?? []) : [];
  return new Set(links.map((l) => prKey(l.slug, l.number)));
}

/** Merge Pull Request…: the pick, then the merge dialog for the pull request picked. */
export function pickToMerge(): void {
  pickPullRequest({
    purpose: "Merge a pull request",
    openOnly: true,
    sections: mergeGroups(threadPullRequests()),
    reason: mergeReason,
    onPick: (pr) => {
      openMergeDialog(pr, { repick: true });
    },
  });
}

/** Review Pull Request…: the pick, then the review dialog for the pull request picked. */
export function pickToReview(): void {
  pickPullRequest({
    purpose: "Review a pull request",
    openOnly: true,
    sections: reviewGroups(threadPullRequests()),
    reason: reviewReason,
    onPick: (pr) => {
      openReviewDialog(pr, { repick: true });
    },
  });
}

/**
 * pr.merge.pick and pr.review.pick in this window, from the palette or a chord: the pick opens
 * once the palette that ran the command has closed.
 */
export function presentPick(pick: () => void): boolean {
  queueMicrotask(pick);
  return true;
}
