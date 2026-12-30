import { Check, CircleX, Eye, FileDiff, MessageSquare, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { canSubmit, disabledVerdicts, initialVerdict, OWN_PULL_REQUEST_NOTE, reviewDialogState, reviewFacts, reviewHint, VERDICT_SPECS, VERDICTS, yourReview, type Verdict } from "@/lib/pr/review";
import { cn } from "@/lib/utils";
import { useKeyboardReturn } from "@/shell/keyboardReturn";
import { runCommand } from "@/stores/commands";
import { useViewerLogin } from "@/stores/gh";
import { pickToReview } from "@/stores/prPick";
import { closeReviewDialog, confirmReview, reviewDraft, reviewRunning, setReviewDraft, useReviewDialogStore, type ReviewDialogOpen } from "@/stores/reviewDialog";
import { PrTextDialog } from "./PrTextDialog";
import { useDialogPullRequest } from "./useDialogPullRequest";

/** The badge per verdict: its icon in the verdict's tone (Comment the review's eye, quiet). */
const badge: Record<Verdict, { icon: LucideIcon; className: string }> = {
  approve: { icon: Check, className: "bg-cf-success-surface text-cf-success-text" },
  "request-changes": { icon: CircleX, className: "bg-cf-error-surface text-cf-error-text" },
  comment: { icon: Eye, className: "bg-cf-surface-sunken text-cf-text-muted" },
};

/** The confirm's icon per verdict. */
const confirmIcon: Record<Verdict, LucideIcon> = { approve: Check, "request-changes": CircleX, comment: MessageSquare };

/**
 * The confirm per verdict: Approve the success fill (as the merge dialog's), Request changes
 * the error tone as text and an outline (never a filled destructive button), Comment the
 * primary button.
 */
const confirmClass: Record<Verdict, string> = {
  approve: "bg-cf-success text-cf-success-foreground hover:bg-cf-success/90",
  "request-changes": "border border-cf-error/40 bg-cf-error-surface text-cf-error-text hover:bg-cf-error/15",
  comment: "",
};

/**
 * The window's review dialog (stores/reviewDialog.ts), mounted in App, in the frame of the dialogs
 * that send a text about a pull request (PrTextDialog): the verdict's icon in its tone, "Review",
 * a segmented Comment | Approve | Request changes, the commit the review is of beside Open diff,
 * the text, and a confirm in the verdict's words and tone. On the viewer's own pull request Approve
 * and Request changes are off and one line says why. It says under the box why it cannot send
 * (merged, closed, pushed to since it opened).
 */
export function ReviewDialogHost() {
  const open = useReviewDialogStore((s) => s.open);
  const shown = useReviewDialogStore((s) => s.shown);
  const { remember, onCloseAutoFocus } = useKeyboardReturn();
  return open && <OpenReviewDialog key={open.seq} open={open} shown={shown} remember={remember} onCloseAutoFocus={onCloseAutoFocus} />;
}

function OpenReviewDialog({ open, shown, remember, onCloseAutoFocus }: { open: ReviewDialogOpen; shown: boolean; remember: () => void; onCloseAutoFocus: (e: Event) => void }) {
  const { pr: prRef } = open;
  const { detail, loadError, retry } = useDialogPullRequest(prRef, shown);
  const viewer = useViewerLogin();
  const draft = useReviewDialogStore((s) => reviewDraft(s, prRef));
  const running = useReviewDialogStore((s) => reviewRunning(s, prRef));
  const refusal = useReviewDialogStore((s) => s.refusal);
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
  const facts = reviewFacts(detail);
  // What the dialog says of its last try: a caller's ask that the user closes on it hears it.
  const shownRefusal = refusal && refusal.facts === facts ? refusal.message : null;
  const Badge = badge[verdict].icon;

  return (
    <PrTextDialog
      open={open}
      shown={shown}
      remember={remember}
      onCloseAutoFocus={onCloseAutoFocus}
      testId="pr-review-dialog"
      data={{ "data-verdict": verdict }}
      badge={
        <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full", badge[verdict].className)} data-testid="pr-review-dialog-badge" aria-hidden>
          <Badge className="size-4" />
        </span>
      }
      heading="Review"
      prTitle={pr?.title ?? ""}
      onPickAnother={() => {
        // The draft stays: Review #N again finds it.
        closeReviewDialog(shownRefusal);
        pickToReview();
      }}
      text={text}
      setText={(t) => {
        setReviewDraft(prRef, { text: t });
      }}
      latestText={() => reviewDraft(useReviewDialogStore.getState(), prRef).text}
      label="Review comment"
      placeholder={spec.placeholder}
      state={state}
      onRetry={retry}
      refusal={shownRefusal}
      onClose={() => {
        closeReviewDialog(shownRefusal);
      }}
      hint={state.sendable ? reviewHint(verdict, text) : ""}
      canSend={(t) => canSubmit(verdict, t) && !disabled.includes(verdict)}
      busy={running !== null}
      confirm={{ label: spec.confirm, busy: running !== null ? VERDICT_SPECS[running].busy : spec.busy, icon: confirmIcon[verdict], className: confirmClass[verdict], ariaLabel: `${spec.confirm} #${String(prRef.number)}` }}
      onConfirm={(t) => confirmReview(verdict, t, first, facts)}
    >
      <RadioGroup
        variant="segmented"
        size="sm"
        aria-label="Verdict"
        value={verdict}
        onValueChange={(v) => {
          const next = VERDICTS.find((x) => x === v);
          if (next) setReviewDraft(prRef, { verdict: next });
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
      <div className="flex min-w-0 items-center gap-2">
        {first !== "" && pr && (
          // The commit the review is of: the one it opened on, which the daemon holds it to.
          <p className="min-w-0 truncate text-caption" data-testid="pr-review-dialog-commit">
            Of commit <span className="text-code">{first.slice(0, 7)}</span> on <span className="text-code">{pr.headRef}</span>
          </p>
        )}
        <Button
          variant="ghost"
          size="xs"
          className="ml-auto shrink-0"
          onClick={() => {
            // The diff beside the pull request; the draft waits for the next open.
            closeReviewDialog(shownRefusal);
            void runCommand("diff.open", { repo: prRef.slug, number: String(prRef.number) });
          }}
          data-testid="pr-review-dialog-diff"
        >
          <FileDiff aria-hidden />
          Open diff
        </Button>
      </div>
    </PrTextDialog>
  );
}
