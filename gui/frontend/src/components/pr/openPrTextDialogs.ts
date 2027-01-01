/**
 * The review and comment dialogs as a call opens them (./ReviewDialog.tsx, ./CommentDialog.tsx):
 * the palette's Review #142 and Comment on #142, the pick of a pull request (stores/prPick.ts), and
 * a caller's pr.review or pr.comment with ask, with what it gave filled in. Each is one per window,
 * for one pull request at a time; open already, it stays as the user left it, with the keyboard,
 * and a caller's ask hears busy. An opening starts on the pull request's draft, with what the
 * caller gives where the user wrote nothing (stores/prTextDialog.ts).
 */
import type { Verdict } from "@/lib/pr/review";
import { defineDialog, openDialog, openedDialogs, type DialogDefinition } from "@/lib/openDialog";
import { openAskedDialog, type AskedAnswer } from "@/stores/askedOpenDialog";
import { commentFromParams, fillCommentDraft, type CommentDraft } from "@/stores/commentDialog";
import { getUiContext } from "@/stores/context";
import { pullRequestDetail, pullRequestKey } from "@/stores/gh";
import { fillReviewDraft, reviewFromParams, type ReviewDraft } from "@/stores/reviewDialog";
import { prRefOf, prRefOfTab, type PrRef } from "@/surfaces/pullrequestTarget";
import { OpenCommentDialog } from "./CommentDialog";
import type { PrTextOpen } from "./PrTextDialog";
import { OpenReviewDialog } from "./ReviewDialog";

/** The window's review dialog. */
export const ReviewPullRequest = defineDialog(OpenReviewDialog);

/** The window's comment dialog. */
export const CommentOnPullRequest = defineDialog(OpenCommentDialog);

/** How one of the two opens, fills its draft and reads a caller's params. */
function openers<D>(definition: DialogDefinition<PrTextOpen, void>, fill: (pr: PrRef, caller: Partial<D>) => void, fromParams: (params: Readonly<Record<string, string>> | undefined) => Partial<D>) {
  /** What it is opened with: the caller's head, else the detail's, else the one it reads first. */
  const opening = (pr: PrRef, head: string | undefined, asked: AskedAnswer | null): PrTextOpen => ({
    pr,
    head: head ?? pullRequestDetail(pullRequestKey(pr.slug, pr.number))?.pullRequest.headSha ?? "",
    asked,
  });
  /** Opens it for pr, with what the caller gives. Open already, it is left as it is: its draft is not filled. */
  const open = (pr: PrRef, caller: Partial<D> = {}, head?: string): void => {
    if (!openedDialogs.getState().some((e) => e.open && e.definition === (definition as unknown))) fill(pr, caller);
    openDialog(definition, opening(pr, head, null)).catch(() => undefined);
  };
  return {
    open,
    /**
     * The palette's row: the dialog for the pull request in front of the user (the focused tab's,
     * or the thread's one open pull request: stores/context.ts), which the row names. false with
     * none, so that the palette asks for the arguments.
     */
    present: (): boolean => {
      const pr = prRefOf(getUiContext().activePullRequest ?? "");
      if (pr === null) return false;
      open(pr);
      return true;
    },
    /** The command with ask (its ShowView): the dialog for the pull request that the call names, with what it gave filled in. */
    presentAsked: (params: Readonly<Record<string, string>> | undefined): void => {
      const pr = prRefOfTab({ params: { slug: params?.repo ?? "", number: params?.number ?? "" } });
      openAskedDialog(params, definition, (asked) => {
        if (pr === null) return "the call named no pull request";
        fill(pr, fromParams(params));
        return opening(pr, params?.head || undefined, asked);
      });
    },
  };
}

const review = openers<ReviewDraft>(ReviewPullRequest, fillReviewDraft, reviewFromParams);
const comment = openers<CommentDraft>(CommentOnPullRequest, fillCommentDraft, commentFromParams);

/** What a caller of the review dialog gives it (all optional). */
export interface ReviewAsk {
  /** The commit the caller was shown, which the review is of; else the detail's, or the one it reads first. */
  head?: string;
  /** The caller's verdict, picked first, unless the user picked one with text of theirs. */
  verdict?: Verdict;
  /** The caller's text, which an empty box starts with: text the user wrote wins. */
  body?: string;
}

/**
 * Opens the review dialog for pr, with what the caller gives (ReviewAsk). The user's own text, and
 * the verdict they picked with it, win over the caller's, which fill only an empty draft. Else the
 * verdict is the dialog's initialVerdict.
 */
export function openReviewDialog(pr: PrRef, { head, verdict, body }: ReviewAsk = {}): void {
  review.open(pr, { ...(verdict && { verdict }), ...(body !== undefined && { text: body }) }, head);
}

/** The palette's Review #142: the review dialog for the pull request in front of the user; false with none. */
export const presentReview = review.present;

/** pr.review with ask (its ShowView): the dialog for the pull request that the call names, with what it gave filled in. */
export const presentAskedReview = review.presentAsked;

/** Opens the comment dialog for pr, with the caller's text where the user wrote none. */
export function openCommentDialog(pr: PrRef, { body }: { body?: string } = {}): void {
  comment.open(pr, body !== undefined ? { text: body } : {});
}

/** The palette's Comment on #142: the comment dialog for the pull request in front of the user; false with none. */
export const presentComment = comment.present;

/** pr.comment with ask (its ShowView): the dialog for the pull request that the call names, with its body filled in. */
export const presentAskedComment = comment.presentAsked;
