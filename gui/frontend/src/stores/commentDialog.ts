/**
 * The app's comment dialog (components/pr/CommentDialog.tsx), one of the dialogs that send a text
 * about a pull request (stores/prTextDialog.ts, which says how it opens, keeps its draft, sends and
 * answers its caller): pr.comment with each pull request's unsent comment. The palette's Comment on
 * #142 opens it for the pull request in front of the user (presentComment), and a caller's
 * pr.comment with ask for the one it names (stores/views.ts), such as the Pull Request page's
 * Comment.
 */
import type { PrRef } from "@/surfaces/pullrequestTarget";
import type { AskedDialog } from "./askedDialog";
import { createPrTextDialog, type PrTextDialogOpen, type PrTextDialogState, type PrTextDraft } from "./prTextDialog";

export type CommentDraft = PrTextDraft;

export type CommentDialogOpen = PrTextDialogOpen;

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

export const useCommentDialogStore = comment.useStore;

/** ref's unsent comment; an empty one when it has none. */
export const commentDraft = (s: Pick<PrTextDialogState<CommentDraft>, "drafts">, ref: PrRef): CommentDraft => comment.draft(s, ref);

/** Whether a comment is being posted on ref. */
export const commentRunning = (s: Pick<PrTextDialogState<CommentDraft>, "running">, ref: PrRef): boolean => comment.running(s, ref) !== null;

/** What a caller of the comment dialog gives it (all optional). */
export interface CommentAsk {
  /** The caller's text, which an empty box starts with: text the user wrote wins. */
  body?: string;
  /** The caller's ask that waits for the dialog. */
  asked?: AskedDialog | null;
  /** The palette opens it: it has Pick another. */
  repick?: boolean;
}

/** Opens the comment dialog for pr, with what the caller gives (CommentAsk). An opening that it replaces answers its caller. */
export function openCommentDialog(pr: PrRef, { body, ...opts }: CommentAsk = {}): void {
  comment.open(pr, { ...opts, ...(body !== undefined && { fill: { text: body } }) });
}

/** Closes the dialog; the draft stays, and a comment it sent runs on. A caller's ask hears the refusal shown (`refused`), else declined. */
export const closeCommentDialog = (refused: string | null = null): void => {
  comment.close(refused);
};

export const setCommentDraft = (ref: PrRef, text: string): void => {
  comment.setDraft(ref, { text });
};

/** The palette's Comment on #142: the comment dialog for the pull request in front of the user, with Pick another; false with none. */
export const presentComment = (): boolean => comment.present();

/** pr.comment with ask (its ShowView): the dialog for the pull request that the call names, with its body filled in. */
export const presentAskedComment = (params: Readonly<Record<string, string>> | undefined): void => {
  comment.presentAsked(params);
};

/** The dialog's confirm: pr.comment with the text; prTextDialog's confirm. */
export const confirmComment = (text: string, facts: string): Promise<void> => comment.confirm({ text }, "", facts);
