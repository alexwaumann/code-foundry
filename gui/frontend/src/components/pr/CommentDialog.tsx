import { commentDialogState, reviewFacts } from "@/lib/pr/review";
import type { DialogRenderProps } from "@/lib/openDialog";
import { commentDraft, commentRunning, confirmComment, setCommentDraft, showComment, useCommentDraftsStore, useCommentRunsStore } from "@/stores/commentDialog";
import { PrTextDialog, type PrTextOpen } from "./PrTextDialog";
import { usePrDialog } from "./usePrDialog";

/**
 * The window's comment dialog (CommentOnPullRequest, ./openPrTextDialogs.ts), in the frame of the
 * dialogs that send a text about a pull request (PrTextDialog): "Comment on pull request", Write and
 * Preview over the text, and Comment. A comment goes on any pull request's conversation, merged
 * and closed ones too, so only one not read yet keeps it from being sent. Its text is the pull
 * request's draft (stores/commentDialog.ts); closed while its comment is posted, the post runs on.
 */
export function OpenCommentDialog({ props: open, resolve, cancel }: DialogRenderProps<PrTextOpen, void>) {
  const { pr: prRef, asked } = open;
  const { detail, loadError, facts, refusal, from, retry, clearRefusal } = usePrDialog(showComment, prRef, asked, reviewFacts, resolve);
  const { text } = useCommentDraftsStore((s) => commentDraft(s, prRef));
  const running = useCommentRunsStore((s) => commentRunning(s, prRef));
  const state = commentDialogState(prRef.number, detail, loadError);
  return (
    <PrTextDialog
      pr={prRef}
      guarded={asked !== null}
      testId="pr-comment-dialog"
      heading="Comment on pull request"
      prTitle={detail?.pullRequest.title ?? ""}
      text={text}
      setText={(t) => {
        setCommentDraft(prRef, t);
        clearRefusal();
      }}
      latestText={() => commentDraft(useCommentDraftsStore.getState(), prRef).text}
      label="Comment"
      placeholder="Leave a comment"
      state={state}
      onRetry={retry}
      refusal={refusal}
      onCancel={cancel}
      canSend={(t) => t.trim() !== ""}
      busy={running}
      confirm={{ label: "Comment", busy: "Commenting…", ariaLabel: `Comment on #${String(prRef.number)}` }}
      onConfirm={(t) => {
        clearRefusal();
        return confirmComment(from, t, facts);
      }}
    />
  );
}
