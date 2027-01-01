/**
 * What of the app's review dialog (components/pr/ReviewDialog.tsx) outlives one opening, as for the
 * dialogs that send a text about a pull request (stores/prTextDialog.ts): each pull request's
 * unsent review, the verdict and the text, and the review being sent with pr.review.
 */
import { VERDICTS, type Verdict } from "@/lib/pr/review";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import type { PrDialogOpening, PrDialogRunsState } from "./prDialogRuns";
import { createPrTextDialog, type PrTextDraftsState } from "./prTextDialog";

export interface ReviewDraft {
  /** The verdict the user picked; null: none yet, so the dialog opens on initialVerdict's. */
  verdict: Verdict | null;
  text: string;
}

const review = createPrTextDialog<ReviewDraft>({
  command: "pr.review",
  empty: { verdict: null, text: "" },
  // The user's own text, and the verdict they picked with it, win over the caller's, which fill
  // only an empty draft. A verdict picked with no text is not kept (the next open starts on the
  // dialog's own).
  fill: (was, caller) => {
    const mine = was.text.trim() !== "";
    return { text: mine ? was.text : (caller.text ?? was.text), verdict: (mine ? was.verdict : null) ?? caller.verdict ?? null };
  },
  fromParams: (params) => {
    const verdict = VERDICTS.find((v) => v === params?.verdict);
    return { ...(verdict && { verdict }), ...(params?.body !== undefined && { text: params.body }) };
  },
  // The review is of `head`, the commit the reviewer was shown.
  args: (sent, head) => ({ verdict: sent.verdict ?? "comment", head }),
  done: (n) => `Reviewed #${String(n)}`,
  failed: (n) => `Could not review #${String(n)}`,
  overtaken: (n) => `#${String(n)} was reviewed by an earlier try`,
});

/** Each pull request's unsent review. */
export const useReviewDraftsStore = review.useDrafts;

/** The reviews being sent, one per pull request. */
export const useReviewRunsStore = review.runs.useStore;

/** The review dialog shows a pull request (while it is open), so that the outcome of a send for it lands there. */
export const showReview = review.runs.show;

/** ref's unsent review; an empty one when it has none. */
export const reviewDraft = (s: PrTextDraftsState<ReviewDraft>, ref: PrRef): ReviewDraft => review.draft(s, ref);

/** The verdict being sent for ref, or null. */
export const reviewRunning = (s: PrDialogRunsState<ReviewDraft>, ref: PrRef): Verdict | null => review.runs.running(s, ref)?.verdict ?? null;

export const setReviewDraft = (ref: PrRef, draft: Partial<ReviewDraft>): void => {
  review.setDraft(ref, draft);
};

/** An opening for ref starts on the draft kept, with what the caller gives where the user wrote nothing. */
export const fillReviewDraft = (ref: PrRef, caller: Partial<ReviewDraft>): void => {
  review.fill(ref, caller);
};

/** What a caller's pr.review with ask gives the dialog, from its params: a verdict and a body. */
export const reviewFromParams = review.fromParams;

/** The dialog's confirm: pr.review with the verdict and text, of `head` (the commit the reviewer was shown); prTextDialog's confirm. */
export const confirmReview = (from: PrDialogOpening, verdict: Verdict, text: string, head: string, facts: string): Promise<void> => review.confirm(from, { verdict, text }, head, facts);
