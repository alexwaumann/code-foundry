import { useState } from "react";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { canSubmit, disabledVerdicts, initialVerdict, OWN_PULL_REQUEST_NOTE, reviewDialogState, reviewFacts, VERDICT_SPECS, VERDICTS, yourReview, type Verdict } from "@/lib/pr/review";
import type { DialogRenderProps } from "@/lib/openDialog";
import { useViewerLogin } from "@/stores/gh";
import { confirmReview, reviewDraft, reviewRunning, setReviewDraft, showReview, useReviewDraftsStore, useReviewRunsStore } from "@/stores/reviewDialog";
import { PrTextDialog, type PrTextOpen } from "./PrTextDialog";
import { usePrDialog } from "./usePrDialog";

/**
 * The window's review dialog (ReviewPullRequest, ./openPrTextDialogs.ts), in the frame of the
 * dialogs that send a text about a pull request (PrTextDialog): "Review pull request", a segmented
 * Comment | Approve | Request changes, the text, the commit the review is of under it, and a main
 * button in the verdict's words, the theme's primary colour for each of them. On the viewer's own
 * pull request Approve and Request changes are off and one line says why. It says above the
 * buttons why it cannot send (merged, closed, pushed to since it opened). Its text is the pull
 * request's draft (stores/reviewDialog.ts); closed while its review is sent, the review runs on.
 */
export function OpenReviewDialog({ props: open, resolve, cancel }: DialogRenderProps<PrTextOpen, void>) {
  const { pr: prRef, asked } = open;
  const { detail, loadError, facts, refusal, from, retry, clearRefusal } = usePrDialog(showReview, prRef, asked, reviewFacts, resolve);
  const viewer = useViewerLogin();
  const draft = useReviewDraftsStore((s) => reviewDraft(s, prRef));
  const running = useReviewRunsStore((s) => reviewRunning(s, prRef));
  // The head it opened at: the caller's, else the first that it reads. The review is of it.
  const [first, setFirst] = useState(open.head);
  const head = detail?.pullRequest.headSha ?? "";
  if (first === "" && head !== "") setFirst(head);
  const moved = first !== "" && head !== "" && head !== first ? { from: first, to: head } : null;

  const pr = detail?.pullRequest;
  const disabled = pr ? disabledVerdicts(pr.author, viewer) : [];
  // With none picked, the verdict it starts on is fixed at its first read of the pull request and
  // the viewer, so that a refresh (a cached copy, then the user's newer review) does not change
  // what a press sends; after that only the user changes it. One that turns out not to be
  // allowed (their own pull request) goes to Comment, which waits for text.
  const [fixed, setFixed] = useState<Verdict | null>(null);
  if (fixed === null && detail && viewer !== "") setFixed(initialVerdict(null, yourReview(detail.reviewers, viewer), disabled));
  const verdict = initialVerdict(draft.verdict ?? fixed, null, disabled);
  const { text } = draft;
  const spec = VERDICT_SPECS[verdict];
  const state = reviewDialogState(prRef.number, detail, loadError, moved);

  return (
    <PrTextDialog
      pr={prRef}
      guarded={asked !== null}
      testId="pr-review-dialog"
      data={{ "data-verdict": verdict }}
      heading="Review pull request"
      prTitle={pr?.title ?? ""}
      footnote={
        first !== "" &&
        pr && (
          // The commit the review is of: the one it opened on, which the daemon holds it to.
          <p className="min-w-0 truncate text-caption" data-testid="pr-review-dialog-commit">
            Of commit <span className="text-code">{first.slice(0, 7)}</span> on <span className="text-code">{pr.headRef}</span>
          </p>
        )
      }
      text={text}
      setText={(t) => {
        setReviewDraft(prRef, { text: t });
        clearRefusal();
      }}
      latestText={() => reviewDraft(useReviewDraftsStore.getState(), prRef).text}
      label="Review comment"
      placeholder={spec.placeholder}
      state={state}
      onRetry={retry}
      refusal={refusal}
      onCancel={cancel}
      canSend={(t) => canSubmit(verdict, t) && !disabled.includes(verdict)}
      busy={running !== null}
      confirm={{ label: spec.confirm, busy: running !== null ? VERDICT_SPECS[running].busy : spec.busy, ariaLabel: `${spec.confirm} #${String(prRef.number)}` }}
      onConfirm={(t) => {
        clearRefusal();
        return confirmReview(from, verdict, t, first, facts);
      }}
    >
      <RadioGroup
        variant="segmented"
        size="sm"
        aria-label="Verdict"
        value={verdict}
        onValueChange={(v) => {
          const next = VERDICTS.find((x) => x === v);
          if (!next) return;
          setReviewDraft(prRef, { verdict: next });
          clearRefusal();
        }}
        className="flex-wrap"
      >
        {VERDICTS.map((v) => (
          <RadioGroupChoice key={v} value={v} disabled={disabled.includes(v)} data-testid={`pr-review-dialog-${v}`}>
            {VERDICT_SPECS[v].title}
          </RadioGroupChoice>
        ))}
      </RadioGroup>
      {disabled.length > 0 && (
        <p className="text-caption" data-testid="pr-review-dialog-own">
          {OWN_PULL_REQUEST_NOTE}
        </p>
      )}
    </PrTextDialog>
  );
}
