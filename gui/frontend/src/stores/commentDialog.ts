/**
 * What of the app's comment dialog (components/pr/CommentDialog.tsx) outlives one opening, as for
 * the dialogs that send a text about a pull request (stores/prTextDialog.ts): each pull request's
 * unsent comment, and the comment being posted with pr.comment.
 */
import type { PrRef } from "@/surfaces/pullrequestTarget";
import type { PrDialogOpening, PrDialogRunsState } from "./prDialogRuns";
import { createPrTextDialog, type PrTextDraft, type PrTextDraftsState } from "./prTextDialog";

export type CommentDraft = PrTextDraft;

const comment = createPrTextDialog<CommentDraft>({
  command: "pr.comment",
  empty: { text: "" },
  // Text the user wrote wins over the caller's, which fills only an empty draft.
  fill: (was, caller) => ({ text: was.text.trim() !== "" ? was.text : (caller.text ?? was.text) }),
  fromParams: (params) => (params?.body !== undefined ? { text: params.body } : {}),
  // A comment is on the conversation, of no commit.
  args: () => ({}),
  done: (n) => `Commented on #${String(n)}`,
  failed: (n) => `Could not comment on #${String(n)}`,
  overtaken: (n) => `The comment on #${String(n)} was posted by an earlier try`,
});

/** Each pull request's unsent comment. */
export const useCommentDraftsStore = comment.useDrafts;

/** The comments being posted, one per pull request. */
export const useCommentRunsStore = comment.runs.useStore;

/** The comment dialog shows a pull request (while it is open), so that the outcome of a post for it lands there. */
export const showComment = comment.runs.show;

/** ref's unsent comment; an empty one when it has none. */
export const commentDraft = (s: PrTextDraftsState<CommentDraft>, ref: PrRef): CommentDraft => comment.draft(s, ref);

/** Whether a comment is being posted on ref. */
export const commentRunning = (s: PrDialogRunsState<CommentDraft>, ref: PrRef): boolean => comment.runs.running(s, ref) !== null;

export const setCommentDraft = (ref: PrRef, text: string): void => {
  comment.setDraft(ref, { text });
};

/** An opening for ref starts on the draft kept, with the caller's text where the user wrote nothing. */
export const fillCommentDraft = (ref: PrRef, caller: Partial<CommentDraft>): void => {
  comment.fill(ref, caller);
};

/** What a caller's pr.comment with ask gives the dialog, from its params: a body. */
export const commentFromParams = comment.fromParams;

/** The dialog's confirm: pr.comment with the text; prTextDialog's confirm. */
export const confirmComment = (from: PrDialogOpening, text: string, facts: string): Promise<void> => comment.confirm(from, { text }, "", facts);
