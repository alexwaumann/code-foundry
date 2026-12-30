/**
 * The app's review dialog (components/pr/ReviewDialog.tsx), one of the dialogs that send a text
 * about a pull request (stores/prTextDialog.ts, which says how it opens, keeps its draft, sends and
 * answers its caller): pr.review with each pull request's unsent review, the verdict and the text.
 * The palette's Review #142 opens it for the pull request in front of the user (presentReview), and
 * a caller's pr.review with ask for the one it names (stores/views.ts).
 */
import { VERDICTS, type Verdict } from "@/lib/pr/review";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import type { AskedDialog } from "./askedDialog";
import { createPrTextDialog, type PrTextDialogOpen, type PrTextDialogState } from "./prTextDialog";

export interface ReviewDraft {
  /** The verdict the user picked; null: none yet, so the dialog opens on initialVerdict's. */
  verdict: Verdict | null;
  text: string;
}

export type ReviewDialogOpen = PrTextDialogOpen;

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

export const useReviewDialogStore = review.useStore;

/** ref's unsent review; an empty one when it has none. */
export const reviewDraft = (s: Pick<PrTextDialogState<ReviewDraft>, "drafts">, ref: PrRef): ReviewDraft => review.draft(s, ref);

/** The verdict being sent for ref, or null. */
export const reviewRunning = (s: Pick<PrTextDialogState<ReviewDraft>, "running">, ref: PrRef): Verdict | null => review.running(s, ref)?.verdict ?? null;

/** What a caller of the review dialog gives it (all optional). */
export interface ReviewAsk {
  /** The commit the caller was shown, which the review is of; else the detail's, or the one it reads first. */
  head?: string;
  /** The caller's verdict, picked first, unless the user picked one with text of theirs. */
  verdict?: Verdict;
  /** The caller's text, which an empty box starts with: text the user wrote wins. */
  body?: string;
  /** The caller's ask that waits for the dialog. */
  asked?: AskedDialog | null;
  /** The palette opens it: it has Pick another. */
  repick?: boolean;
}

/**
 * Opens the review dialog for pr, with what the caller gives (ReviewAsk). The user's own text, and
 * the verdict they picked with it, win over the caller's, which fill only an empty draft. Else the
 * verdict is the dialog's initialVerdict. An opening that it replaces answers its caller.
 */
export function openReviewDialog(pr: PrRef, { verdict, body, ...opts }: ReviewAsk = {}): void {
  review.open(pr, { ...opts, fill: { ...(verdict && { verdict }), ...(body !== undefined && { text: body }) } });
}

/**
 * Closes the dialog; the draft stays, and a review it sent runs on. A caller's ask hears the
 * refusal that the dialog shows (`refused`), else declined.
 */
export const closeReviewDialog = (refused: string | null = null): void => {
  review.close(refused);
};

export const setReviewDraft = (ref: PrRef, draft: Partial<ReviewDraft>): void => {
  review.setDraft(ref, draft);
};

/** The palette's Review #142: the review dialog for the pull request in front of the user, with Pick another; false with none. */
export const presentReview = (): boolean => review.present();

/** pr.review with ask (its ShowView): the dialog for the pull request that the call names, with what it gave filled in. */
export const presentAskedReview = (params: Readonly<Record<string, string>> | undefined): void => {
  review.presentAsked(params);
};

/** The dialog's confirm: pr.review with the verdict and text, of `head` (the commit the reviewer was shown); prTextDialog's confirm. */
export const confirmReview = (verdict: Verdict, text: string, head: string, facts: string): Promise<void> => review.confirm({ verdict, text }, head, facts);
