/**
 * The palette's Merge Pull Request…, Review Pull Request…, Comment on Pull Request… and Request a
 * Review… (pr.merge.pick, pr.review.pick, pr.comment.pick, pr.request-review.pick, the window's
 * own): Go to Pull Request as a pick of the open pull requests (a comment's of any that the list
 * has), in groups, with those that cannot be merged or reviewed now dimmed and the reason
 * (lib/pr/palettePick.ts). The pick opens the merge, review, comment or Request a Review dialog.
 * The row of the pull request in front ("Merge #142 …") is pr.merge's.
 */
import { prKey } from "@/lib/knownPrs";
import { commentGroups, mergeGroups, mergeReason, reviewGroups, reviewReason } from "@/lib/pr/palettePick";
import { openCommentDialog } from "./commentDialog";
import { getUiContext } from "./context";
import { pickPullRequest } from "./gotoPick";
import { openMergeDialog } from "@/components/pr/openMergeDialog";
import { openRequestReviewDialog } from "./requestReviewDialog";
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
      openMergeDialog(pr);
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
      openReviewDialog(pr);
    },
  });
}

/**
 * Comment on Pull Request…: the pick, then the comment dialog for the pull request picked. Merged
 * and closed ones are there too, when the list has them.
 */
export function pickToComment(): void {
  pickPullRequest({
    purpose: "Comment on a pull request",
    sections: commentGroups(threadPullRequests()),
    onPick: (pr) => {
      openCommentDialog(pr);
    },
  });
}

/** Request a Review…: the pick of an open pull request, this thread's first, then the Request a Review dialog for it. */
export function pickToRequestReview(): void {
  pickPullRequest({
    purpose: "Request a review on a pull request",
    openOnly: true,
    sections: commentGroups(threadPullRequests()),
    onPick: (pr) => {
      openRequestReviewDialog(pr);
    },
  });
}

/**
 * pr.merge.pick, pr.review.pick, pr.comment.pick and pr.request-review.pick in this window, from the palette or a chord: the pick opens
 * once the palette that ran the command has closed.
 */
export function presentPick(pick: () => void): boolean {
  queueMicrotask(pick);
  return true;
}
