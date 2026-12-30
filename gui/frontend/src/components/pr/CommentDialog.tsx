import { MessageSquare } from "lucide-react";
import { commentDialogState, commentHint, reviewFacts } from "@/lib/pr/review";
import { useKeyboardReturn } from "@/shell/keyboardReturn";
import { closeCommentDialog, commentDraft, commentRunning, confirmComment, setCommentDraft, useCommentDialogStore, type CommentDialogOpen } from "@/stores/commentDialog";
import { pickToComment } from "@/stores/prPick";
import { PrTextDialog } from "./PrTextDialog";
import { useDialogPullRequest } from "./useDialogPullRequest";

/**
 * The window's comment dialog (stores/commentDialog.ts), mounted in App, in the frame of the
 * dialogs that send a text about a pull request (PrTextDialog): a speech bubble in the quiet tone
 * of a review's Comment, "Comment", Write and Preview over the text, and Comment. A comment goes on
 * any pull request's conversation, merged and closed ones too, so only one not read yet keeps it
 * from being sent.
 */
export function CommentDialogHost() {
  const open = useCommentDialogStore((s) => s.open);
  const shown = useCommentDialogStore((s) => s.shown);
  const { remember, onCloseAutoFocus } = useKeyboardReturn();
  return open && <OpenCommentDialog key={open.seq} open={open} shown={shown} remember={remember} onCloseAutoFocus={onCloseAutoFocus} />;
}

function OpenCommentDialog({ open, shown, remember, onCloseAutoFocus }: { open: CommentDialogOpen; shown: boolean; remember: () => void; onCloseAutoFocus: (e: Event) => void }) {
  const { pr: prRef } = open;
  const { detail, loadError, retry } = useDialogPullRequest(prRef, shown);
  const { text } = useCommentDialogStore((s) => commentDraft(s, prRef));
  const running = useCommentDialogStore((s) => commentRunning(s, prRef));
  const refusal = useCommentDialogStore((s) => s.refusal);
  const state = commentDialogState(prRef.number, detail, loadError);
  const facts = reviewFacts(detail);
  // What the dialog says of its last try: a caller's ask that the user closes on it hears it.
  const shownRefusal = refusal && refusal.facts === facts ? refusal.message : null;
  return (
    <PrTextDialog
      open={open}
      shown={shown}
      remember={remember}
      onCloseAutoFocus={onCloseAutoFocus}
      testId="pr-comment-dialog"
      badge={
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-cf-surface-sunken text-cf-text-muted" data-testid="pr-comment-dialog-badge" aria-hidden>
          <MessageSquare className="size-4" />
        </span>
      }
      heading="Comment"
      prTitle={detail?.pullRequest.title ?? ""}
      onPickAnother={() => {
        // The draft stays: Comment on #N again finds it.
        closeCommentDialog(shownRefusal);
        pickToComment();
      }}
      text={text}
      setText={(t) => {
        setCommentDraft(prRef, t);
      }}
      latestText={() => commentDraft(useCommentDialogStore.getState(), prRef).text}
      label="Comment"
      placeholder="Leave a comment"
      preview
      state={state}
      onRetry={retry}
      refusal={shownRefusal}
      onClose={() => {
        closeCommentDialog(shownRefusal);
      }}
      hint={state.sendable ? commentHint(text) : ""}
      canSend={(t) => t.trim() !== ""}
      busy={running}
      confirm={{ label: "Comment", busy: "Commenting…", icon: MessageSquare, ariaLabel: `Comment on #${String(prRef.number)}` }}
      onConfirm={(t) => confirmComment(t, facts)}
    />
  );
}
